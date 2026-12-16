import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import {
  extractTextbookImageContent,
  generateAiTutorReplyStateless,
} from './src/lib/ai-tutor.ts';
import { isBootstrapAdminEmail } from './src/lib/defaultCatalog.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { isGeminiConfigured } from './src/lib/gemini-client.ts';
import { transcribeAudioBufferToText } from './src/lib/lecture-transcriber.ts';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function stripUnsafeKeys(value: unknown, depth = 0): unknown {
  if (depth > 12 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripUnsafeKeys(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    clean[key] = stripUnsafeKeys(val, depth + 1);
  }
  return clean;
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '6mb' }));

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (/(\%00|\0|\.\.%2f|\.\.%5c|\.\.\\|\.\.\/)/i.test(req.originalUrl || '')) {
    return res.status(400).json({ error: 'Malformed API request path.' });
  }
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    req.body = stripUnsafeKeys(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    for (const key of Object.keys(req.query)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        delete (req.query as Record<string, unknown>)[key];
      }
    }
  }
  next();
});

// Global HTTP Security Headers (iframe & Firebase-popup compatible)
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Origin-Agent-Cluster', '?1');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader(
    'Content-Security-Policy',
    "base-uri 'self'; form-action 'self'; object-src 'self' blob:; frame-src 'self' blob: https://checkout.paystack.com; script-src-attr 'none'"
  );
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  }
  next();
});

const EXPLICIT_ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean)
);

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const originHeader = req.headers.origin;
  if (originHeader && EXPLICIT_ALLOWED_ORIGINS.size > 0) {
    const normalizedOrigin = originHeader.trim().replace(/\/+$/, '').toLowerCase();
    if (EXPLICIT_ALLOWED_ORIGINS.has(normalizedOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Embedded-Frame, X-Requested-With'
      );
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }
  }
  next();
});

// Sliding-window rate limiters
function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message: string;
}) {
  const buckets = new Map<string, number[]>();
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) buckets.delete(key);
      else buckets.set(key, fresh);
    }
  }, Math.min(options.windowMs, 60_000));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${getClientIp(req)}:${req.baseUrl || req.path}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const recent = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length >= options.maxRequests) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((recent[0] + options.windowMs - now) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: options.message });
    }
    recent.push(now);
    buckets.set(key, recent);
    next();
  };
}

const apiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 240,
  message: 'Too many requests. Please slow down and try again shortly.',
});

const paymentRateLimiter = createRateLimiter({
  windowMs: 10 * 60_000,
  maxRequests: 30,
  message: 'Too many payment requests. Please wait a moment and try again.',
});

const aiChatRateLimiter = createRateLimiter({
  windowMs: 5 * 60_000,
  maxRequests: 35,
  message: 'Too many AI Tutor messages sent rapidly. Please pause a moment and try again.',
});

app.use('/api', apiRateLimiter);

interface FirebaseAuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
}

async function requireFirebaseAuth(
  req: FirebaseAuthRequest,
  res: Response,
  next: NextFunction
) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication token missing.' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email || decoded.email_verified !== true) {
      return res.status(403).json({
        error: 'Please verify your email address before continuing.',
      });
    }
    req.firebaseUser = decoded;
    next();
  } catch (err) {
    console.warn('Firebase token verification failed:', err instanceof Error ? err.message : err);
    return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
  }
}

function requireVerifiedAdmin(
  req: FirebaseAuthRequest,
  res: Response,
  next: NextFunction
) {
  const email = req.firebaseUser?.email;
  if (!req.firebaseUser?.email_verified || !isBootstrapAdminEmail(email)) {
    return res.status(403).json({ error: 'Administrator access required.' });
  }
  next();
}

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 24 * 1024 * 1024 },
});

function resolvePaystackCallbackUrl(req: Request): string | undefined {
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl && /^https?:\/\//i.test(appUrl) && !appUrl.includes('MY_APP_URL')) {
    return appUrl.replace(/\/+$/, '');
  }

  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim()) {
    try {
      const parsed = new URL(originHeader.trim());
      if (
        parsed.protocol === 'https:' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1'
      ) {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // ignore invalid origin
    }
  }

  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const host = forwardedHost || req.headers.host;
  if (host && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) {
    const isLocal =
      host.startsWith('localhost') || host.startsWith('127.0.0.1');
    const proto = isLocal ? 'http' : 'https';
    return `${proto}://${host}`;
  }
  return undefined;
}

// ==================== STATELESS API ROUTES ====================

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    mode: 'stateless-firebase',
    geminiConfigured: isGeminiConfigured(),
    paystackConfigured: Boolean(process.env.PAYSTACK_SECRET_KEY?.trim()),
  });
});

app.post(
  '/api/payments/initialize',
  paymentRateLimiter,
  requireFirebaseAuth,
  async (req: FirebaseAuthRequest, res: Response) => {
    try {
      const { email, amountNgn, reference, metadata } = req.body as {
        email?: string;
        amountNgn?: number;
        reference?: string;
        metadata?: Record<string, unknown>;
      };

      const cleanRef = typeof reference === 'string' ? reference.trim() : '';
      if (!/^(GES|PAD)-\d+-[A-F0-9]{6}$/.test(cleanRef)) {
        return res.status(400).json({ error: 'Valid payment reference is required.' });
      }
      const parsedAmount = Math.floor(Number(amountNgn));
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > 1_000_000) {
        return res.status(400).json({ error: 'Valid course payment amount is required.' });
      }

      const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
      if (!paystackKey || parsedAmount === 0) {
        return res.json({ sandboxMode: true });
      }

      const callbackUrl = resolvePaystackCallbackUrl(req);
      const initRes = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: req.firebaseUser?.email || email,
          amount: parsedAmount * 100,
          currency: 'NGN',
          reference: cleanRef,
          ...(callbackUrl ? { callback_url: callbackUrl } : {}),
          metadata: {
            ...(metadata && typeof metadata === 'object' ? metadata : {}),
            userUid: req.firebaseUser?.uid,
            paymentScope: 'per_course',
          },
        }),
      });
      const initJson = (await initRes.json()) as {
        status?: boolean;
        message?: string;
        data?: { authorization_url?: string };
      };
      if (initRes.ok && initJson.status && initJson.data?.authorization_url) {
        return res.json({
          sandboxMode: false,
          authorizationUrl: initJson.data.authorization_url,
        });
      }

      return res.status(502).json({
        error: initJson.message || 'Unable to initialize Paystack checkout.',
      });
    } catch (error) {
      console.error('Payment initialization failed:', error);
      res.status(500).json({ error: 'Unable to initialize course payment.' });
    }
  }
);

app.post(
  '/api/payments/verify',
  paymentRateLimiter,
  requireFirebaseAuth,
  async (req: FirebaseAuthRequest, res: Response) => {
    try {
      const { reference, expectedAmountNgn } = req.body as {
        reference?: string;
        expectedAmountNgn?: number;
      };
      const cleanRef = typeof reference === 'string' ? reference.trim() : '';
      if (!/^(GES|PAD)-\d+-[A-F0-9]{6}$/.test(cleanRef)) {
        return res.status(400).json({ error: 'Valid payment reference is required.' });
      }

      const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
      if (!paystackKey) {
        return res.json({ verified: true, sandboxMode: true });
      }

      const verifyRes = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(cleanRef)}`,
        {
          headers: { Authorization: `Bearer ${paystackKey}` },
        }
      );
      const verifyJson = (await verifyRes.json()) as {
        status?: boolean;
        data?: { status?: string; amount?: number; currency?: string };
      };
      const expectedKobo =
        typeof expectedAmountNgn === 'number' && Number.isFinite(expectedAmountNgn) && expectedAmountNgn > 0
          ? Math.round(expectedAmountNgn * 100)
          : 0;
      const ok = Boolean(
        verifyRes.ok &&
          verifyJson.status &&
          verifyJson.data?.status === 'success' &&
          (!verifyJson.data?.currency || verifyJson.data.currency === 'NGN') &&
          (verifyJson.data?.amount ?? 0) >= expectedKobo
      );
      if (!ok) {
        return res.status(400).json({ error: 'Paystack payment verification failed.' });
      }

      res.json({ verified: true, sandboxMode: false });
    } catch (error) {
      console.error('Payment verification failed:', error);
      res.status(500).json({ error: 'Unable to verify payment.' });
    }
  }
);

app.post(
  '/api/student/ai/chat',
  aiChatRateLimiter,
  requireFirebaseAuth,
  async (req: FirebaseAuthRequest, res: Response) => {
    try {
      if (!isGeminiConfigured()) {
        return res.status(503).json({
          error: 'AI Study Assistant is not configured yet (missing GEMINI_API_KEY).',
        });
      }

      const {
        message,
        studentName,
        studentLevel,
        scopeSemester,
        history,
        coursesSummary,
        lectureExcerpts,
        textbookExcerpts,
      } = req.body as {
        message?: string;
        studentName?: string;
        studentLevel?: string;
        scopeSemester?: number;
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        coursesSummary?: string;
        lectureExcerpts?: Array<{
          id: number;
          courseCode: string;
          topicTitle: string;
          academicLevel: string;
          text: string;
        }>;
        textbookExcerpts?: Array<{
          id: number;
          bookTitle: string;
          courseCode: string;
          pageLabel: string;
          academicLevel: string;
          text: string;
        }>;
      };

      const cleanMessage = typeof message === 'string' ? message.trim() : '';
      if (!cleanMessage || cleanMessage.length > 4000) {
        return res.status(400).json({
          error: 'Please enter a study question between 1 and 4,000 characters.',
        });
      }

      const reply = await generateAiTutorReplyStateless({
        message: cleanMessage,
        studentName: String(studentName || req.firebaseUser?.name || 'Student').slice(0, 120),
        studentLevel: String(studentLevel || '100 Level').slice(0, 40),
        scopeSemester,
        history: Array.isArray(history) ? history.slice(-10) : [],
        coursesSummary: typeof coursesSummary === 'string' ? coursesSummary.slice(0, 6000) : '',
        lectureExcerpts: Array.isArray(lectureExcerpts) ? lectureExcerpts.slice(0, 12) : [],
        textbookExcerpts: Array.isArray(textbookExcerpts) ? textbookExcerpts.slice(0, 12) : [],
      });

      res.json(reply);
    } catch (error) {
      console.error('AI Study chat failed:', error);
      const status = (error as { status?: number })?.status;
      if (status === 429) {
        return res.status(429).json({
          error: 'The AI Study Assistant is experiencing high demand. Please retry in a few seconds.',
        });
      }
      if (status === 400 || status === 403) {
        return res.status(502).json({
          error: 'AI service configuration check failed. Please check GEMINI_API_KEY.',
        });
      }
      res.status(500).json({
        error: 'Unable to generate an AI response right now. Please try again shortly.',
      });
    }
  }
);

app.post(
  '/api/admin/lectures/transcribe',
  requireFirebaseAuth,
  requireVerifiedAdmin,
  audioUpload.single('audio'),
  async (req: FirebaseAuthRequest, res: Response) => {
    try {
      if (!isGeminiConfigured()) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY is required for AI audio transcription.',
        });
      }
      const file = req.file;
      if (!file || file.buffer.length === 0) {
        return res.status(400).json({ error: 'Audio file is required.' });
      }
      const courseCode = String(req.body?.courseCode || 'PAD 101').slice(0, 32);
      const topicTitle = String(req.body?.topicTitle || 'Lecture').slice(0, 240);
      const mimeType = String(req.body?.mimeType || file.mimetype || 'audio/mpeg');

      const transcriptText = await transcribeAudioBufferToText(
        file.buffer,
        mimeType,
        { courseCode, topicTitle, fileName: file.originalname }
      );
      if (!transcriptText) {
        return res.status(422).json({
          error: 'No spoken speech could be transcribed from this audio file.',
        });
      }
      res.json({ transcriptText });
    } catch (error) {
      console.error('Admin lecture transcription failed:', error);
      res.status(500).json({
        error: 'Unable to transcribe lecture audio right now.',
      });
    }
  }
);

app.post(
  '/api/admin/textbooks/extract',
  requireFirebaseAuth,
  requireVerifiedAdmin,
  async (req: FirebaseAuthRequest, res: Response) => {
    try {
      if (!isGeminiConfigured()) {
        return res.json({ extractedText: '' });
      }
      const { imageBase64, mimeType, bookTitle, courseCode, pageLabel } =
        req.body as {
          imageBase64?: string;
          mimeType?: string;
          bookTitle?: string;
          courseCode?: string;
          pageLabel?: string;
        };
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res.status(400).json({ error: 'Textbook image data is required.' });
      }
      const buffer = Buffer.from(imageBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
        return res.status(400).json({ error: 'Invalid textbook image size.' });
      }
      const extractedText = await extractTextbookImageContent(
        buffer,
        String(mimeType || 'image/jpeg'),
        {
          bookTitle: String(bookTitle || 'Textbook').slice(0, 200),
          courseCode: String(courseCode || 'PAD').slice(0, 32),
          pageLabel: String(pageLabel || 'Page 1').slice(0, 80),
        }
      );
      res.json({ extractedText });
    } catch (error) {
      console.error('Textbook OCR extraction failed:', error);
      res.status(500).json({ error: 'Unable to extract textbook page text.' });
    }
  }
);

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Server error:', err);
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Uploaded file exceeds the 24 MB transcription limit.' });
    }
    return res.status(400).json({ error: 'Invalid file upload request.' });
  }
  res.status(400).json({ error: 'Request could not be processed.' });
});

app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

const DEFAULT_PUBLIC_SITE_URL =
  'https://ais-pre-fylphyfbklup6vlbxjingv-96811931168.europe-west2.run.app';

function resolvePublicSiteUrl(req: Request): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured) && !configured.includes('MY_APP_URL')) {
    return configured;
  }
  const rawHost = String(
    req.headers['x-forwarded-host'] || req.headers.host || ''
  )
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (
    rawHost &&
    /^[a-z0-9.-]+(?::\d{1,5})?$/.test(rawHost) &&
    !rawHost.startsWith('127.0.0.1') &&
    !rawHost.startsWith('localhost')
  ) {
    const rawProto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    return `${proto}://${rawHost}`;
  }
  const vercelHost = (
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL ||
    ''
  )
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (vercelHost) {
    return `https://${vercelHost}`;
  }
  if (rawHost && /^[a-z0-9.-]+(?::\d{1,5})?$/.test(rawHost)) {
    return `${req.secure ? 'https' : 'http'}://${rawHost}`;
  }
  return DEFAULT_PUBLIC_SITE_URL;
}

app.get('/robots.txt', (req: Request, res: Response) => {
  const siteUrl = resolvePublicSiteUrl(req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(
    [
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/',
      '',
      `Sitemap: ${siteUrl}/sitemap.xml`,
    ].join('\n')
  );
});

app.get('/sitemap.xml', (req: Request, res: Response) => {
  const siteUrl = resolvePublicSiteUrl(req);
  const today = new Date().toISOString().split('T')[0];
  const entries = [
    { loc: `${siteUrl}/`, changefreq: 'daily', priority: '1.0' },
    { loc: `${siteUrl}/#features`, changefreq: 'weekly', priority: '0.8' },
    { loc: `${siteUrl}/#about`, changefreq: 'weekly', priority: '0.8' },
    { loc: `${siteUrl}/#faq`, changefreq: 'weekly', priority: '0.7' },
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries
    .map(
      (entry) =>
        `  <url>\n    <loc>${entry.loc}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>\n  </url>`
    )
    .join('\n')}\n</urlset>\n`;
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(xml);
});

async function startServer() {
  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 300_000;

  if (process.env.NODE_ENV !== 'production') {
    app.get('/manifest.webmanifest', (_req, res) => {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.json({
        id: '/',
        name: 'Public Admin Lecture Platform',
        short_name: 'Public Admin',
        description:
          'Course-based Public Administration audio & video lectures and lecture notes Progressive Web Application.',
        theme_color: '#4A2C1D',
        background_color: '#120B08',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      });
    });

    app.get('/sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Service-Worker-Allowed', '/');
      res.send(
        `
self.addEventListener('install', (event) => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) {
    return;
  }
});
`.trim()
      );
    });

    const vitePkg = 'vite';
    const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkg);
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const distIndexPath = path.join(distDir, 'index.html');
    let cachedIndexHtml: string | null = null;
    try {
      cachedIndexHtml = fs.readFileSync(distIndexPath, 'utf-8');
    } catch {
      cachedIndexHtml = null;
    }
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req: Request, res: Response) => {
      if (!cachedIndexHtml) {
        return res.sendFile(distIndexPath);
      }
      const siteUrl = resolvePublicSiteUrl(req);
      const html = cachedIndexHtml.split(DEFAULT_PUBLIC_SITE_URL).join(siteUrl);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Public Admin Lecture Platform running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
