import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { db, isDatabaseConfigured } from './src/db/index.ts';
import {
  academicSessions,
  aiChatMessages,
  cbtAttempts,
  cbtExams,
  cbtQuestions,
  courses,
  lectureProgress,
  lectures,
  mediaChunks,
  notifications,
  payments,
  pdfMaterials,
  semesterConfigs,
  textbookImages,
  users,
} from './src/db/schema.ts';
import {
  ACADEMIC_LEVELS,
  ensureCoursesForSession,
  ensureInitialAcademicSeed,
} from './src/db/seed.ts';
import {
  extractTextbookImageContent,
  generateAiTutorReply,
  getStudentChatHistory,
  loadTextbookImageBytes,
} from './src/lib/ai-tutor.ts';
import {
  buildSimplePdfFromLines,
  parseCbtExamPdfs,
} from './src/lib/cbt-pdf-parser.ts';
import {
  DEFAULT_CBT_QUESTIONS_PER_ATTEMPT,
  generateCbtExamFromAudioAndTextbooks,
  prepareCbtAttemptQuestionIds,
  prepareNextCbtSourcesStep,
} from './src/lib/cbt-ai-generator.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { isGeminiConfigured } from './src/lib/gemini-client.ts';
import {
  ensureLectureTranscribed,
  transcribeLectureAudio,
} from './src/lib/lecture-transcriber.ts';
import {
  AUDIO_DIR,
  MEDIA_CHUNK_BYTES,
  PDF_DIR,
  VIDEO_DIR,
  buildSeedAudioBuffer,
  buildSeedPdfBuffer,
  deleteMediaFromDbAndDisk,
  detectImageMimeFromBuffer,
  ensureStorageDirs,
  getUploadedMediaMeta,
  listExistingDbMediaNames,
  readMediaBufferFromDb,
  readMediaByteRangeFromDb,
  resolveAudioPath,
  resolveImagePath,
  resolvePdfPath,
  resolveVideoPath,
  saveMediaBufferToDb,
  saveMediaChunkToDb,
  validateUploadedAudioBuffer,
  validateUploadedImageBuffer,
  validateUploadedPdfBuffer,
  validateUploadedVideoBuffer,
} from './src/lib/media-storage.ts';
import type { CbtOptionLetter } from './src/types.ts';
import { CURRENT_LEGAL_TERMS_VERSION } from './src/lib/legalTerms.ts';
import type { AuthRequest } from './src/middleware/auth.ts';
import {
  clearSessionCookie,
  hashPassword,
  isDesignatedAdminEmail,
  issueMediaStreamToken,
  issueSessionToken,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  verifyMediaStreamToken,
  verifyPassword,
  verifyPasswordTimingSafe,
} from './src/middleware/auth.ts';

dotenv.config();
ensureStorageDirs();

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
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      (req as Request & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);

// Block null-byte / directory-traversal probes and strip prototype-pollution keys on /api/*
app.use('/api', (req: Request, res: Response, next: express.NextFunction) => {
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
app.use((req: Request, res: Response, next: express.NextFunction) => {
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

// Optional explicit CORS for split frontend/backend hosting via ALLOWED_ORIGINS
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
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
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

// Same-Origin / CSRF enforcement for state-changing /api/* requests
app.use('/api', (req: Request, res: Response, next: express.NextFunction) => {
  // Paystack webhooks are server-to-server and authenticated via HMAC-SHA512 signature
  if (req.path === '/payments/paystack-webhook') {
    return next();
  }
  if (
    req.method === 'POST' ||
    req.method === 'PUT' ||
    req.method === 'PATCH' ||
    req.method === 'DELETE'
  ) {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '')
      .trim()
      .toLowerCase();
    const originHeader = req.headers.origin;

    const allowedHosts = new Set<string>();
    const addHostCandidates = (raw?: string) => {
      if (!raw) return;
      for (const part of raw.split(',')) {
        const cleaned = part.trim().toLowerCase();
        if (cleaned) {
          allowedHosts.add(cleaned);
          allowedHosts.add(cleaned.replace(/:\d+$/, ''));
        }
      }
    };

    for (const allowedOrigin of EXPLICIT_ALLOWED_ORIGINS) {
      try {
        addHostCandidates(new URL(allowedOrigin).host);
      } catch {
        // ignore invalid origin
      }
    }

    addHostCandidates(req.headers['x-forwarded-host'] as string | undefined);
    addHostCandidates(req.headers.host);
    addHostCandidates(process.env.NG_ALLOWED_HOSTS);
    if (process.env.VERCEL_URL) {
      addHostCandidates(process.env.VERCEL_URL);
    }
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
      addHostCandidates(process.env.VERCEL_PROJECT_PRODUCTION_URL);
    }
    if (process.env.APP_URL) {
      try {
        const appHost = new URL(process.env.APP_URL).host.toLowerCase();
        addHostCandidates(appHost);
        if (appHost.startsWith('ais-dev-')) {
          addHostCandidates(appHost.replace(/^ais-dev-/, 'ais-pre-'));
        }
      } catch {
        // ignore invalid APP_URL
      }
    }

    if (
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH'
    ) {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (
        contentType.includes('application/x-www-form-urlencoded') ||
        contentType.includes('text/plain')
      ) {
        return res
          .status(415)
          .json({ error: 'Unsupported content type for API mutation.' });
      }
    }

    const refererHeader = req.headers.referer;
    const customRequestedWith = String(req.headers['x-requested-with'] || '').trim();
    const isHostAllowed = (rawUrl: string): boolean => {
      try {
        const parsed = new URL(rawUrl);
        return (
          allowedHosts.has(parsed.host.toLowerCase()) ||
          allowedHosts.has(parsed.hostname.toLowerCase())
        );
      } catch {
        return false;
      }
    };

    if (secFetchSite === 'cross-site') {
      const allowedCrossOrigin =
        (originHeader ? isHostAllowed(originHeader) : false) ||
        (!originHeader && refererHeader ? isHostAllowed(refererHeader) : false);
      if (!allowedCrossOrigin) {
        return res
          .status(403)
          .json({ error: 'Forbidden: Cross-origin request blocked.' });
      }
    }

    if (originHeader) {
      try {
        const originUrl = new URL(originHeader);
        const originHost = originUrl.host.toLowerCase();
        const originHostname = originUrl.hostname.toLowerCase();
        const isSameOriginFetch =
          secFetchSite === 'same-origin' || secFetchSite === 'same-site';
        const isAllowedHost =
          allowedHosts.has(originHost) || allowedHosts.has(originHostname);

        if (!isSameOriginFetch && !isAllowedHost) {
          return res
            .status(403)
            .json({ error: 'Forbidden: Cross-origin request blocked.' });
        }
      } catch {
        return res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      }
    } else if (req.headers.cookie && !req.headers.authorization) {
      const hasTrustedHeader = customRequestedWith === 'GES-Audio-Client';
      const hasSameOriginReferer = refererHeader ? isHostAllowed(refererHeader) : false;
      if (
        !hasTrustedHeader &&
        !hasSameOriginReferer &&
        secFetchSite !== 'same-origin' &&
        secFetchSite !== 'same-site'
      ) {
        return res
          .status(403)
          .json({ error: 'Forbidden: Missing CSRF verification header.' });
      }
    }
  }
  next();
});

// Sliding-window in-memory rate limiters & brute-force lockout trackers
function getClientIp(req: Request): string {
  // Rely on Express's trust-proxy-resolved req.ip instead of raw leftmost X-Forwarded-For to prevent IP spoofing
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

  return (req: Request, res: Response, next: express.NextFunction) => {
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
  maxRequests: 480,
  message: 'Too many requests. Please slow down and try again shortly.',
});

const bulkUploadRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 2400,
  message: 'Upload rate exceeded temporarily. Please pause a few seconds and retry.',
});

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  maxRequests: 30,
  message:
    'Too many authentication attempts. Please wait a few minutes before trying again.',
});

const paymentRateLimiter = createRateLimiter({
  windowMs: 10 * 60_000,
  maxRequests: 25,
  message: 'Too many payment requests. Please wait a moment and try again.',
});

const resetRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  maxRequests: 10,
  message: 'Too many password reset requests. Please wait 15 minutes and try again.',
});

const aiChatRateLimiter = createRateLimiter({
  windowMs: 5 * 60_000,
  maxRequests: 35,
  message: 'Too many AI Tutor messages sent rapidly. Please pause a moment and try again.',
});

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (
    req.path === '/admin/media/chunk' ||
    req.path === '/admin/textbooks/upload-bundle' ||
    req.path === '/admin/textbooks/batch'
  ) {
    return bulkUploadRateLimiter(req, res, next);
  }
  return apiRateLimiter(req, res, next);
});

app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
  if (req.path === '/health') return next();
  if (!isDatabaseConfigured()) {
    return res.status(503).json({
      error:
        'Database is not configured on this server. Add DATABASE_URL (or POSTGRES_URL from Vercel Postgres/Neon) in your Vercel Project Environment Variables and redeploy.',
    });
  }
  try {
    await ensureInitialAcademicSeed();
    next();
  } catch (err) {
    console.error('Database initialization failed:', err);
    res.status(503).json({
      error:
        'Unable to connect to or initialize the PostgreSQL database. Check your DATABASE_URL setting and try again.',
    });
  }
});

const failedLoginTracker = new Map<
  string,
  { count: number; lockedUntil: number }
>();
const failedResetTracker = new Map<
  string,
  { count: number; lockedUntil: number }
>();

const COMMON_WEAK_PASSWORDS = new Set([
  'password1',
  'password123',
  'qwerty123',
  '12345678a',
  'admin1234',
  'letmein123',
  'welcome123',
  'passw0rd1',
  'gesaudio1',
  'publicadmin1',
]);

function isValidPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function validateStrongPassword(password: string, emailHint?: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password cannot exceed 128 characters.';
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)) {
    return 'Password must include both letters and at least one number or symbol.';
  }
  const lower = password.trim().toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return 'Please choose a stronger, less predictable password.';
  }
  if (emailHint) {
    const localPart = emailHint.trim().toLowerCase().split('@')[0] || '';
    if (localPart.length >= 4 && lower.includes(localPart)) {
      return 'Password cannot contain your email address.';
    }
  }
  return null;
}

function unlinkSafe(filePath?: string) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failure
  }
}

// Multer storage configurations for audio, video, and PDF uploads
const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac', '.webm', '.flac']);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/ogg',
  'audio/aac',
  'audio/webm',
  'audio/flac',
  'audio/x-flac',
]);

const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.ogv', '.3gp']);
const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
  'video/x-matroska',
  'video/x-msvideo',
  'video/ogg',
  'video/3gpp',
]);

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_AUDIO_EXTS.has(ext) || ALLOWED_AUDIO_MIMES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only MP3, WAV, M4A, OGG, AAC, WebM, or FLAC audio files are allowed.'));
    }
  },
});

const lectureMultiUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 150 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'videoFile') {
      if (ALLOWED_VIDEO_EXTS.has(ext) || ALLOWED_VIDEO_MIMES.has(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error('Only MP4, WebM, MOV, M4V, MKV, AVI, or OGV video files are allowed.'));
      }
      return;
    }
    if (ALLOWED_AUDIO_EXTS.has(ext) || ALLOWED_AUDIO_MIMES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only MP3, WAV, M4A, OGG, AAC, WebM, or FLAC audio files are allowed.'));
    }
  },
}).fields([
  { name: 'audioFile', maxCount: 1 },
  { name: 'videoFile', maxCount: 1 },
]);

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.pdf' || file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files (.pdf) are allowed.'));
    }
  },
});

const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
});

const imageBundleUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 16, fileSize: 3 * 1024 * 1024 },
});

const ALLOWED_IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.jfif',
  '.pjpeg',
  '.webp',
  '.gif',
  '.heic',
  '.heif',
  '.avif',
  '.bmp',
  '.tif',
  '.tiff',
  '.svg',
  '.ico',
  '.dng',
  '.jxl',
  '.jp2',
  '.apng',
]);

function buildUploadFileName(
  kind: 'audio' | 'video' | 'pdf' | 'image',
  originalName?: string,
  mimeType?: string
): string {
  if (kind === 'pdf') {
    return `pdf_${crypto.randomUUID()}.pdf`;
  }
  if (kind === 'video') {
    const ext = path.extname(originalName || '').toLowerCase();
    const safeVidExt = ALLOWED_VIDEO_EXTS.has(ext)
      ? ext
      : mimeType?.includes('webm')
        ? '.webm'
        : mimeType?.includes('quicktime')
          ? '.mov'
          : mimeType?.includes('matroska')
            ? '.mkv'
            : mimeType?.includes('ogg')
              ? '.ogv'
              : '.mp4';
    return `video_${crypto.randomUUID()}${safeVidExt}`;
  }
  if (kind === 'image') {
    const ext = path.extname(originalName || '').toLowerCase();
    const safeImgExt = ALLOWED_IMAGE_EXTS.has(ext)
      ? ext
      : mimeType?.includes('png')
        ? '.png'
        : mimeType?.includes('webp')
          ? '.webp'
          : mimeType?.includes('gif')
            ? '.gif'
            : mimeType?.includes('heic') || mimeType?.includes('heif')
              ? '.heic'
              : mimeType?.includes('avif')
                ? '.avif'
                : mimeType?.includes('bmp')
                  ? '.bmp'
                  : mimeType?.includes('tiff')
                    ? '.tiff'
                    : '.jpg';
    return `tb_${crypto.randomUUID()}${safeImgExt}`;
  }
  const ext = path.extname(originalName || '').toLowerCase();
  const safeExt = ALLOWED_AUDIO_EXTS.has(ext)
    ? ext
    : mimeType?.includes('wav')
      ? '.wav'
      : mimeType?.includes('ogg')
        ? '.ogg'
        : mimeType?.includes('flac')
          ? '.flac'
          : mimeType?.includes('mp4') || mimeType?.includes('m4a')
            ? '.m4a'
            : '.mp3';
  return `upload_${crypto.randomUUID()}${safeExt}`;
}

function sanitizeUser(u: typeof users.$inferSelect) {
  return {
    id: u.id,
    uid: u.uid,
    fullName: u.fullName,
    email: u.email,
    role: u.role,
    academicLevel: u.academicLevel,
    currentSessionId: u.currentSessionId,
    needsOnboarding: u.needsOnboarding,
    termsAcceptedVersion: u.termsAcceptedVersion ?? null,
    termsAcceptedAt: u.termsAcceptedAt ? u.termsAcceptedAt.toISOString() : null,
    createdAt: u.createdAt,
  };
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function nextAcademicSessionName(currentName: string): string {
  const match = currentName.match(/^(\d{4})\/(\d{4})$/);
  if (match) {
    const y1 = Number(match[1]) + 1;
    const y2 = Number(match[2]) + 1;
    return `${y1}/${y2}`;
  }
  const year = new Date().getFullYear();
  return `${year}/${year + 1}`;
}

async function ensureConfigsForSession(sessionId: number) {
  const existing = await db
    .select()
    .from(semesterConfigs)
    .where(eq(semesterConfigs.sessionId, sessionId));
  if (existing.length > 0) return;

  const priceByLevel: Record<string, number> = {
    '100 Level': 2500,
    '200 Level': 3000,
    '300 Level': 3500,
    '400 Level': 4000,
  };

  for (const level of ACADEMIC_LEVELS) {
    for (const semesterNumber of [1, 2]) {
      await db
        .insert(semesterConfigs)
        .values({
          sessionId,
          academicLevel: level,
          semesterNumber,
          isActive: true,
          priceNgn: priceByLevel[level] || 2500,
          description: `${level} ${
            semesterNumber === 1 ? 'First' : 'Second'
          } Semester Public Administration lectures and downloadable lecture notes.`,
        })
        .onConflictDoNothing();
    }
  }
}

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

// ==================== AUTH ROUTES ====================

app.get('/api/auth/admin-status', async (_req: Request, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const envPasscodeActive = Boolean(
      process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0
    );
    const adminsWithPassword = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'admin'), sql`${users.passwordHash} IS NOT NULL`))
      .limit(1);

    res.json({
      hasClaimedAdmin: adminsWithPassword.length > 0,
      envPasscodeActive,
    });
  } catch (error) {
    console.error('Failed checking admin status:', error);
    res.status(500).json({ error: 'Unable to check administrator setup status.' });
  }
});

app.post('/api/auth/admin-claim', authRateLimiter, async (req: Request, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    if (process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0) {
      return res.status(403).json({
        error: 'Administrator passcode is managed via server Secrets.',
      });
    }

    const { fullName, email, password } = req.body as {
      fullName?: string;
      email?: string;
      password?: string;
    };

    if (!fullName || !email || !password) {
      return res.status(400).json({ error: 'Full name, Gmail, and password are required.' });
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const pwErr = validateStrongPassword(password);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const [currentSession] = await db
      .select()
      .from(academicSessions)
      .where(eq(academicSessions.isCurrent, true))
      .limit(1);

    const passwordHash = hashPassword(password);

    const claimed = await db.transaction(async (tx) => {
      const existingAdmin = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'admin'), sql`${users.passwordHash} IS NOT NULL`))
        .limit(1);

      if (existingAdmin.length > 0) {
        return null;
      }

      const [existingByEmail] = await tx
        .select()
        .from(users)
        .where(eq(users.email, cleanEmail))
        .limit(1);

      if (existingByEmail) {
        const [updated] = await tx
          .update(users)
          .set({
            fullName: fullName.trim(),
            passwordHash,
            role: 'admin',
            needsOnboarding: false,
          })
          .where(eq(users.id, existingByEmail.id))
          .returning();
        return updated;
      }

      const [created] = await tx
        .insert(users)
        .values({
          uid: `local:${crypto.randomUUID()}`,
          fullName: fullName.trim(),
          email: cleanEmail,
          passwordHash,
          role: 'admin',
          academicLevel: '400 Level',
          currentSessionId: currentSession?.id ?? null,
          needsOnboarding: false,
        })
        .returning();
      return created;
    });

    if (!claimed) {
      return res.status(409).json({
        error: 'An administrator account has already been claimed. Please sign in.',
      });
    }

    const token = issueSessionToken(
      claimed.uid,
      claimed.email,
      claimed.passwordHash,
      true,
      claimed.tokenEpoch ?? 1
    );
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user: sanitizeUser(claimed) });
  } catch (error) {
    console.error('Admin claim failed:', error);
    res.status(500).json({ error: 'Failed to claim administrator account.' });
  }
});

app.post('/api/auth/admin-passcode-login', authRateLimiter, async (req: Request, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const expected = process.env.ADMIN_PASSCODE?.trim();
    if (!expected) {
      return res.status(400).json({ error: 'Server passcode login is not configured.' });
    }
    const { email, passcode } = req.body as { email?: string; passcode?: string };
    if (!email || !passcode || typeof passcode !== 'string' || !isValidEmail(email.trim())) {
      return res.status(400).json({ error: 'Valid email and passcode are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const lockKey = `admin-passcode:${getClientIp(req)}:${cleanEmail}`;
    const lockEntry = failedLoginTracker.get(lockKey);
    if (lockEntry && lockEntry.lockedUntil > Date.now()) {
      const waitMinutes = Math.ceil((lockEntry.lockedUntil - Date.now()) / 60_000);
      return res.status(429).json({
        error: `Too many failed administrator passcode attempts. Try again in ${waitMinutes} minute(s).`,
      });
    }

    const a = crypto.createHash('sha256').update(passcode).digest();
    const b = crypto.createHash('sha256').update(expected).digest();
    if (!crypto.timingSafeEqual(a, b)) {
      const nextCount = (lockEntry?.count || 0) + 1;
      failedLoginTracker.set(lockKey, {
        count: nextCount,
        lockedUntil: nextCount >= 5 ? Date.now() + 15 * 60_000 : 0,
      });
      return res.status(401).json({ error: 'Invalid administrator passcode.' });
    }

    failedLoginTracker.delete(lockKey);
    const [currentSession] = await db
      .select()
      .from(academicSessions)
      .where(eq(academicSessions.isCurrent, true))
      .limit(1);

    const [adminUser] = await db
      .insert(users)
      .values({
        uid: `admin:${cleanEmail}`,
        fullName: 'Platform Administrator',
        email: cleanEmail,
        role: 'admin',
        academicLevel: '400 Level',
        currentSessionId: currentSession?.id ?? null,
        needsOnboarding: false,
      })
      .onConflictDoUpdate({
        target: users.email,
        set: { role: 'admin', needsOnboarding: false },
      })
      .returning();

    const token = issueSessionToken(
      adminUser.uid,
      adminUser.email,
      adminUser.passwordHash,
      true,
      adminUser.tokenEpoch ?? 1
    );
    setSessionCookie(req, res, token);
    res.json({ token, user: sanitizeUser(adminUser) });
  } catch (error) {
    console.error('Admin passcode login failed:', error);
    res.status(500).json({ error: 'Administrator sign-in failed.' });
  }
});

app.post('/api/auth/register', authRateLimiter, async (req: Request, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const {
      fullName,
      email,
      password,
      academicLevel,
      joinedWhatsappChannel,
      acceptedLegalTerms,
    } = req.body as {
      fullName?: string;
      email?: string;
      password?: string;
      academicLevel?: string;
      joinedWhatsappChannel?: boolean;
      acceptedLegalTerms?: boolean;
    };

    if (!fullName || !email || !password || !academicLevel) {
      return res.status(400).json({
        error: 'Full name, Gmail address, password, and academic level are required.',
      });
    }
    if (joinedWhatsappChannel !== true) {
      return res.status(400).json({
        error: 'You must join the Public Admin Lecture WhatsApp group before creating an account.',
      });
    }
    if (acceptedLegalTerms !== true) {
      return res.status(400).json({
        error: 'You must read and accept the Legal Terms & Conditions and No-Refund Policy before creating an account.',
      });
    }

    const cleanName = fullName.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (cleanName.length < 2 || cleanName.length > 100) {
      return res.status(400).json({ error: 'Please enter a valid full name.' });
    }
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid Gmail address.' });
    }
    const pwErr = validateStrongPassword(password, cleanEmail);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }
    if (!ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number])) {
      return res.status(400).json({ error: 'Invalid academic level selected.' });
    }

    if (isDesignatedAdminEmail(cleanEmail)) {
      return res
        .status(409)
        .json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, cleanEmail))
      .limit(1);
    if (existing.length > 0) {
      return res
        .status(409)
        .json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const [currentSession] = await db
      .select()
      .from(academicSessions)
      .where(eq(academicSessions.isCurrent, true))
      .limit(1);

    const passwordHash = hashPassword(password);
    const uid = `local:${crypto.randomUUID()}`;
    const now = new Date();

    const [created] = await db
      .insert(users)
      .values({
        uid,
        fullName: cleanName,
        email: cleanEmail,
        passwordHash,
        role: 'student',
        academicLevel,
        currentSessionId: currentSession?.id ?? null,
        needsOnboarding: false,
        termsAcceptedVersion: CURRENT_LEGAL_TERMS_VERSION,
        termsAcceptedAt: now,
        termsAcceptedIp: getClientIp(req),
      })
      .returning();

    const token = issueSessionToken(
      created.uid,
      created.email,
      created.passwordHash,
      true,
      created.tokenEpoch ?? 1
    );
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user: sanitizeUser(created) });
  } catch (error) {
    console.error('Registration failed:', error);
    res.status(500).json({ error: 'Unable to complete registration. Please try again.' });
  }
});

app.post('/api/auth/login', authRateLimiter, async (req: Request, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const {
      email,
      password,
      rememberMe,
    } = req.body as {
      email?: string;
      password?: string;
      rememberMe?: boolean;
    };
    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Gmail address and password are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const lockKey = `${getClientIp(req)}:${cleanEmail}`;
    const lockEntry = failedLoginTracker.get(lockKey);
    if (lockEntry && lockEntry.lockedUntil > Date.now()) {
      const waitMinutes = Math.ceil((lockEntry.lockedUntil - Date.now()) / 60_000);
      return res.status(429).json({
        error: `Account sign-in temporarily locked due to repeated failed attempts. Try again in ${waitMinutes} minute(s).`,
      });
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, cleanEmail))
      .limit(1);

    const isPasswordValid = verifyPasswordTimingSafe(password, user?.passwordHash);
    if (!user || !isPasswordValid) {
      const nextCount = (lockEntry?.count || 0) + 1;
      failedLoginTracker.set(lockKey, {
        count: nextCount,
        lockedUntil: nextCount >= 8 ? Date.now() + 15 * 60_000 : 0,
      });
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    failedLoginTracker.delete(lockKey);
    const keepSignedIn = rememberMe !== false;
    const token = issueSessionToken(
      user.uid,
      user.email,
      user.passwordHash,
      keepSignedIn,
      user.tokenEpoch ?? 1
    );
    setSessionCookie(req, res, token, keepSignedIn);
    res.json({ token, user: sanitizeUser(user) });
  } catch (error) {
    console.error('Login failed:', error);
    res.status(500).json({ error: 'Unable to sign in. Please try again.' });
  }
});

app.post('/api/auth/firebase-sync', authRateLimiter, (_req: Request, res: Response) => {
  return res.status(403).json({
    error:
      'Google Sign-In has been disabled. Please sign in with your Gmail address and password.',
  });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/logout-all', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    await db
      .update(users)
      .set({ tokenEpoch: sql`${users.tokenEpoch} + 1` })
      .where(eq(users.id, user.id));
    clearSessionCookie(req, res);
    res.json({ ok: true, message: 'All active sessions on every device have been signed out.' });
  } catch (error) {
    console.error('Logout all failed:', error);
    res.status(500).json({ error: 'Unable to revoke active sessions.' });
  }
});

app.post('/api/auth/accept-terms', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const { acceptedLegalTerms } = req.body as { acceptedLegalTerms?: boolean };
    if (acceptedLegalTerms !== true) {
      return res.status(400).json({
        error: 'Explicit acceptance of the Legal Terms & Conditions and No-Refund Policy is required.',
      });
    }
    const [updated] = await db
      .update(users)
      .set({
        termsAcceptedVersion: CURRENT_LEGAL_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        termsAcceptedIp: getClientIp(req),
      })
      .where(eq(users.id, user.id))
      .returning();

    res.json({ user: sanitizeUser(updated) });
  } catch (error) {
    console.error('Accept legal terms failed:', error);
    res.status(500).json({ error: 'Unable to record legal acceptance.' });
  }
});

app.post('/api/auth/forgot-password', resetRateLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body as { email?: string };
    if (!email || typeof email !== 'string' || !isValidEmail(email.trim())) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const resetKey = `${getClientIp(req)}:${cleanEmail}`;
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, cleanEmail))
      .limit(1);

    if (user) {
      const code = String(crypto.randomInt(100000, 999999));
      const codeHash = crypto.createHash('sha256').update(code).digest('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await db
        .update(users)
        .set({
          resetTokenHash: codeHash,
          resetExpiresAt: expiresAt,
        })
        .where(eq(users.id, user.id));
      failedResetTracker.delete(resetKey);
    }

    res.json({
      message:
        'If an account exists for that email address, a 6-digit reset code has been generated. Contact your administrator if you need immediate code verification.',
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Unable to process password reset request.' });
  }
});

app.post('/api/auth/reset-password', resetRateLimiter, async (req: Request, res: Response) => {
  try {
    const { email, code, newPassword } = req.body as {
      email?: string;
      code?: string;
      newPassword?: string;
    };

    if (
      !email ||
      !code ||
      !newPassword ||
      typeof email !== 'string' ||
      typeof code !== 'string' ||
      typeof newPassword !== 'string' ||
      !/^\d{6}$/.test(code.trim())
    ) {
      return res
        .status(400)
        .json({ error: 'Valid email, 6-digit reset code, and new password are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const resetKey = `${getClientIp(req)}:${cleanEmail}`;
    const lockEntry = failedResetTracker.get(resetKey);
    if (lockEntry && lockEntry.lockedUntil > Date.now()) {
      const waitMinutes = Math.ceil((lockEntry.lockedUntil - Date.now()) / 60_000);
      return res.status(429).json({
        error: `Too many failed reset attempts. Try again in ${waitMinutes} minute(s).`,
      });
    }

    const pwErr = validateStrongPassword(newPassword, cleanEmail);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const codeHash = crypto.createHash('sha256').update(code.trim()).digest('hex');

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, cleanEmail))
      .limit(1);

    if (
      !user ||
      !user.resetTokenHash ||
      !user.resetExpiresAt ||
      user.resetExpiresAt.getTime() < Date.now()
    ) {
      return res.status(400).json({ error: 'Invalid or expired reset code.' });
    }

    const a = Buffer.from(codeHash);
    const b = Buffer.from(user.resetTokenHash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      const nextCount = (lockEntry?.count || 0) + 1;
      failedResetTracker.set(resetKey, {
        count: nextCount,
        lockedUntil: nextCount >= 5 ? Date.now() + 15 * 60_000 : 0,
      });
      if (nextCount >= 5) {
        await db
          .update(users)
          .set({ resetTokenHash: null, resetExpiresAt: null })
          .where(eq(users.id, user.id));
        return res.status(429).json({
          error: 'Too many invalid reset attempts. Please wait 15 minutes and request a new reset code.',
        });
      }
      return res.status(400).json({ error: 'Invalid or expired reset code.' });
    }

    failedResetTracker.delete(resetKey);
    await db
      .update(users)
      .set({
        passwordHash: hashPassword(newPassword),
        resetTokenHash: null,
        resetExpiresAt: null,
        tokenEpoch: sql`${users.tokenEpoch} + 1`,
      })
      .where(eq(users.id, user.id));

    res.json({ message: 'Password updated successfully. You can now sign in.' });
  } catch (error) {
    console.error('Reset password failed:', error);
    res.status(500).json({ error: 'Unable to reset password.' });
  }
});

app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const user = req.dbUser!;
    const sessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    const refreshedToken = issueSessionToken(
      user.uid,
      user.email,
      user.passwordHash,
      true,
      user.tokenEpoch ?? 1
    );
    setSessionCookie(req, res, refreshedToken, true);
    res.json({
      user: sanitizeUser(user),
      sessions,
    });
  } catch (error) {
    console.error('Fetch me failed:', error);
    res.status(500).json({ error: 'Unable to load account details.' });
  }
});

app.patch('/api/auth/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const { fullName, academicLevel } = req.body as {
      fullName?: string;
      academicLevel?: string;
    };

    const updates: Partial<typeof users.$inferInsert> = {};
    if (fullName && fullName.trim().length >= 2) {
      updates.fullName = fullName.trim();
    }
    if (
      academicLevel &&
      ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number]) &&
      (user.needsOnboarding || user.role === 'admin')
    ) {
      updates.academicLevel = academicLevel;
      updates.needsOnboarding = false;
    }

    if (Object.keys(updates).length === 0) {
      return res.json({ user: sanitizeUser(user) });
    }

    const [updated] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, user.id))
      .returning();

    res.json({ user: sanitizeUser(updated) });
  } catch (error) {
    console.error('Profile update failed:', error);
    res.status(500).json({ error: 'Unable to update profile.' });
  }
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const { currentPassword, newPassword } = req.body as {
      currentPassword?: string;
      newPassword?: string;
    };

    if (!newPassword) {
      return res.status(400).json({ error: 'New password is required.' });
    }
    const pwErr = validateStrongPassword(newPassword, user.email);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    if (user.passwordHash) {
      if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
    }

    const newHash = hashPassword(newPassword);
    const [updatedUser] = await db
      .update(users)
      .set({
        passwordHash: newHash,
        tokenEpoch: sql`${users.tokenEpoch} + 1`,
      })
      .where(eq(users.id, user.id))
      .returning();

    const freshToken = issueSessionToken(
      user.uid,
      user.email,
      newHash,
      true,
      updatedUser?.tokenEpoch ?? (user.tokenEpoch ?? 1) + 1
    );
    setSessionCookie(req, res, freshToken);
    res.json({
      message: 'Password updated successfully.',
      token: freshToken,
    });
  } catch (error) {
    console.error('Change password failed:', error);
    res.status(500).json({ error: 'Unable to update password.' });
  }
});

// ==================== STUDENT DASHBOARD & LEARNING ====================

function getAccessibleLevelsForUser(user: {
  role: string;
  academicLevel: string;
}): string[] {
  if (user.role === 'admin') {
    return [...ACADEMIC_LEVELS];
  }
  if (user.academicLevel === 'Graduated') {
    return ['400 Level'];
  }
  if (
    ACADEMIC_LEVELS.includes(
      user.academicLevel as (typeof ACADEMIC_LEVELS)[number]
    )
  ) {
    return [user.academicLevel];
  }
  return ['100 Level'];
}

function isUserAllowedForLevel(
  user: { role: string; academicLevel: string },
  targetLevel: string
): boolean {
  return getAccessibleLevelsForUser(user).includes(targetLevel);
}

async function hasVerifiedCourseAccess(params: {
  userId: number;
  sessionId: number;
  courseId?: number | null;
  academicLevel: string;
  semesterNumber: number;
}): Promise<boolean> {
  if (params.courseId) {
    const [paidCourse] = await db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.userId, params.userId),
          eq(payments.courseId, params.courseId),
          eq(payments.status, 'verified')
        )
      )
      .limit(1);
    return Boolean(paidCourse);
  }

  const [paidLegacy] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.userId, params.userId),
        eq(payments.sessionId, params.sessionId),
        eq(payments.academicLevel, params.academicLevel),
        eq(payments.semesterNumber, params.semesterNumber),
        eq(payments.status, 'verified')
      )
    )
    .limit(1);
  return Boolean(paidLegacy);
}

app.get('/api/student/dashboard', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const user = req.dbUser!;

    // Reconcile any completed Paystack payments whose redirect/callback didn't reach the client
    await reconcilePendingPaystackPaymentsForUser(user.id);

    const allSessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));

    const currentSession =
      allSessions.find((s) => s.isCurrent) || allSessions[0];

    const requestedSessionId =
      user.role === 'admin' && Number(req.query.sessionId)
        ? Number(req.query.sessionId)
        : user.currentSessionId || currentSession?.id;
    const activeSession =
      allSessions.find((s) => s.id === requestedSessionId) || currentSession;

    if (!activeSession) {
      return res.status(404).json({ error: 'No academic session found.' });
    }

    const accessibleLevels = getAccessibleLevelsForUser(user);
    const defaultLevel = accessibleLevels[0];
    const requestedLevel =
      user.role === 'admin' &&
      typeof req.query.level === 'string' &&
      accessibleLevels.includes(req.query.level)
        ? req.query.level
        : defaultLevel;

    let levelCourses = await db
      .select()
      .from(courses)
      .where(
        and(
          eq(courses.sessionId, activeSession.id),
          eq(courses.academicLevel, requestedLevel)
        )
      )
      .orderBy(asc(courses.sortOrder), asc(courses.id));

    if (levelCourses.length === 0) {
      const hasAnyInSession = await db
        .select({ id: courses.id })
        .from(courses)
        .where(eq(courses.sessionId, activeSession.id))
        .limit(1);
      if (hasAnyInSession.length === 0) {
        await ensureCoursesForSession(activeSession.id, currentSession?.id);
        levelCourses = await db
          .select()
          .from(courses)
          .where(
            and(
              eq(courses.sessionId, activeSession.id),
              eq(courses.academicLevel, requestedLevel)
            )
          )
          .orderBy(asc(courses.sortOrder), asc(courses.id));
      }
    }

    const allUserPayments = await db
      .select()
      .from(payments)
      .where(eq(payments.userId, user.id))
      .orderBy(desc(payments.createdAt));

    const userPayments =
      user.role === 'admin'
        ? allUserPayments
        : allUserPayments.filter((p) => p.academicLevel === requestedLevel);

    const paidCourseSet = new Set(
      userPayments
        .filter((p) => p.status === 'verified' && typeof p.courseId === 'number')
        .map((p) => p.courseId as number)
    );

    const paidCourseIds = Array.from(
      new Set(
        userPayments
          .map((p) => p.courseId)
          .filter((id): id is number => typeof id === 'number' && id > 0)
      )
    );
    const paidCoursesMeta =
      paidCourseIds.length > 0
        ? await db
            .select({
              id: courses.id,
              courseCode: courses.courseCode,
              title: courses.title,
            })
            .from(courses)
            .where(inArray(courses.id, paidCourseIds))
        : [];
    const paidCourseMap = new Map(paidCoursesMeta.map((c) => [c.id, c]));

    const allLectures = await db
      .select()
      .from(lectures)
      .where(
        and(
          eq(lectures.sessionId, activeSession.id),
          eq(lectures.academicLevel, requestedLevel)
        )
      )
      .orderBy(asc(lectures.topicOrder), asc(lectures.id));

    const nonSeedMediaNames = Array.from(
      new Set(
        allLectures
          .flatMap((l) => [l.audioFileName, l.videoFileName])
          .filter((n): n is string => typeof n === 'string' && n.length > 0 && !n.startsWith('seed_'))
      )
    );
    const existingDbMediaSet = await listExistingDbMediaNames(nonSeedMediaNames);

    const allPdfs = await db
      .select()
      .from(pdfMaterials)
      .where(
        and(
          eq(pdfMaterials.sessionId, activeSession.id),
          eq(pdfMaterials.academicLevel, requestedLevel)
        )
      )
      .orderBy(asc(pdfMaterials.id));

    const progressRows = await db
      .select()
      .from(lectureProgress)
      .where(eq(lectureProgress.userId, user.id));

    const progressByLecture = new Map(
      progressRows.map((p) => [p.lectureId, p])
    );

    const rawNotifications = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, user.id))
      .orderBy(desc(notifications.createdAt))
      .limit(30);

    const userNotifications =
      user.role === 'admin'
        ? rawNotifications
        : rawNotifications.filter(
            (n) =>
              !n.targetLevel ||
              n.targetLevel === requestedLevel ||
              (user.academicLevel === 'Graduated' && n.type === 'graduation')
          );

    const courseBlocks = levelCourses.map((course) => {
      const isPaid = user.role === 'admin' || paidCourseSet.has(course.id);

      const isActive = Boolean(course.isActive);
      let accessStatus: 'paid' | 'available' | 'not_activated' | 'locked' = 'locked';
      if (isPaid) {
        accessStatus = 'paid';
      } else if (isActive) {
        accessStatus = 'available';
      } else {
        accessStatus = 'not_activated';
      }

      const courseLectures = allLectures.filter((l) => l.courseId === course.id);
      const coursePdfs = allPdfs.filter((p) => p.courseId === course.id);
      const totalDurationSeconds = courseLectures.reduce(
        (sum, l) => sum + (l.durationSeconds || 0),
        0
      );
      const audioCount = courseLectures.filter((l) => Boolean(l.audioFileName)).length;
      const videoCount = courseLectures.filter((l) => Boolean(l.videoFileName)).length;

      return {
        id: course.id,
        sessionId: course.sessionId,
        academicLevel: course.academicLevel,
        semesterNumber: course.semesterNumber,
        courseCode: course.courseCode,
        title: course.title,
        description: course.description,
        priceNgn: course.priceNgn,
        isActive,
        isPaid,
        sortOrder: course.sortOrder,
        accessStatus,
        lectureCount: courseLectures.length,
        audioCount,
        videoCount,
        pdfCount: coursePdfs.length,
        totalDurationSeconds,
        lectures: courseLectures.map((l) => {
          const prog = progressByLecture.get(l.id);
          const hasAudio = Boolean(l.audioFileName);
          const hasVideo = Boolean(l.videoFileName);
          const audioMissing =
            hasAudio &&
            !l.audioFileName!.startsWith('seed_') &&
            !existingDbMediaSet.has(l.audioFileName!) &&
            !fs.existsSync(resolveAudioPath(l.audioFileName!));
          const videoMissing =
            hasVideo &&
            !l.videoFileName!.startsWith('seed_') &&
            !existingDbMediaSet.has(l.videoFileName!) &&
            !fs.existsSync(resolveVideoPath(l.videoFileName!));
          return {
            id: l.id,
            sessionId: l.sessionId,
            courseId: course.id,
            academicLevel: l.academicLevel,
            semesterNumber: l.semesterNumber,
            topicOrder: l.topicOrder,
            courseCode: l.courseCode || course.courseCode,
            courseTitle: course.title,
            topicTitle: l.topicTitle,
            description: l.description,
            durationSeconds: l.durationSeconds,
            audioMimeType: l.audioMimeType,
            audioSizeBytes: l.audioSizeBytes,
            videoMimeType: l.videoMimeType,
            videoSizeBytes: l.videoSizeBytes,
            hasAudio,
            hasVideo,
            allowOfflineDownload: isPaid && hasAudio ? l.allowOfflineDownload : false,
            locked: !isPaid,
            audioMissing,
            videoMissing,
            progress: isPaid
              ? {
                  positionSeconds: prog?.positionSeconds ?? 0,
                  status: prog?.status ?? 'not_started',
                  updatedAt: prog?.updatedAt ?? null,
                }
              : null,
          };
        }),
        pdfs: coursePdfs.map((p) => ({
          id: p.id,
          sessionId: p.sessionId,
          courseId: course.id,
          academicLevel: p.academicLevel,
          semesterNumber: p.semesterNumber,
          lectureId: p.lectureId,
          courseCode: course.courseCode,
          courseTitle: course.title,
          title: p.title,
          category: p.category,
          fileSizeBytes: p.fileSizeBytes,
          locked: !isPaid,
        })),
      };
    });

    res.json({
      user: sanitizeUser(user),
      currentSession,
      selectedSession: activeSession,
      selectedLevel: requestedLevel,
      accessibleLevels,
      sessions: allSessions,
      courses: courseBlocks,
      payments: userPayments.map((p) => ({
        ...p,
        courseCode: p.courseId ? paidCourseMap.get(p.courseId)?.courseCode || null : null,
        courseTitle: p.courseId ? paidCourseMap.get(p.courseId)?.title || null : null,
        sessionName:
          allSessions.find((s) => s.id === p.sessionId)?.name || 'Session',
      })),
      notifications: userNotifications,
    });
  } catch (error) {
    console.error('Student dashboard fetch failed:', error);
    res.status(500).json({ error: 'Unable to load academic dashboard.' });
  }
});

app.post('/api/lectures/:id/progress', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const lectureId = Number(req.params.id);
    if (!Number.isInteger(lectureId) || lectureId <= 0) {
      return res.status(400).json({ error: 'Invalid lecture ID.' });
    }

    const [lecture] = await db
      .select()
      .from(lectures)
      .where(eq(lectures.id, lectureId))
      .limit(1);
    if (!lecture) {
      return res.status(404).json({ error: 'Lecture not found.' });
    }

    if (user.role !== 'admin') {
      if (!isUserAllowedForLevel(user, lecture.academicLevel)) {
        return res.status(403).json({
          error: `This lecture belongs to ${lecture.academicLevel}. You can only access ${user.academicLevel} courses.`,
        });
      }
      const hasAccess = await hasVerifiedCourseAccess({
        userId: user.id,
        sessionId: lecture.sessionId,
        courseId: lecture.courseId,
        academicLevel: lecture.academicLevel,
        semesterNumber: lecture.semesterNumber,
      });
      if (!hasAccess) {
        return res.status(403).json({ error: 'Course payment required.' });
      }
    }

    const { positionSeconds, status } = req.body as {
      positionSeconds?: number;
      status?: string;
    };

    const safePos = Math.max(0, Math.floor(Number(positionSeconds) || 0));
    const safeStatus =
      status === 'completed' || status === 'in_progress' || status === 'not_started'
        ? status
        : safePos > 0
          ? 'in_progress'
          : 'not_started';

    const [saved] = await db
      .insert(lectureProgress)
      .values({
        userId: user.id,
        lectureId: lecture.id,
        positionSeconds: safePos,
        status: safeStatus,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [lectureProgress.userId, lectureProgress.lectureId],
        set: {
          positionSeconds: safePos,
          status: safeStatus,
          updatedAt: new Date(),
        },
      })
      .returning();

    res.json({ progress: saved });
  } catch (error) {
    console.error('Save progress failed:', error);
    res.status(500).json({ error: 'Unable to save lecture progress.' });
  }
});

app.post('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const notifId = Number(req.params.id);
    if (!isValidPositiveId(notifId)) {
      return res.status(400).json({ error: 'Invalid notification ID.' });
    }
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, notifId), eq(notifications.userId, user.id)));
    res.json({ ok: true });
  } catch (error) {
    console.error('Mark notification read failed:', error);
    res.status(500).json({ error: 'Unable to update notification.' });
  }
});

app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.userId, user.id));
    res.json({ ok: true });
  } catch (error) {
    console.error('Mark all notifications read failed:', error);
    res.status(500).json({ error: 'Unable to update notifications.' });
  }
});

// ==================== PAYMENT & ACCESS CONTROL ====================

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

async function verifyPaystackWithGateway(
  reference: string,
  expectedAmountNgn: number,
  paystackKey: string
): Promise<boolean> {
  const verifyRes = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: { Authorization: `Bearer ${paystackKey}` },
    }
  );
  const verifyJson = (await verifyRes.json()) as {
    status?: boolean;
    data?: { status?: string; amount?: number; currency?: string };
  };
  return Boolean(
    verifyRes.ok &&
      verifyJson.status &&
      verifyJson.data?.status === 'success' &&
      (!verifyJson.data?.currency || verifyJson.data.currency === 'NGN') &&
      (verifyJson.data?.amount ?? 0) >= expectedAmountNgn * 100
  );
}

async function finalizeVerifiedPaymentRecord(
  paymentRow: typeof payments.$inferSelect
): Promise<typeof payments.$inferSelect> {
  if (paymentRow.status === 'verified') {
    return paymentRow;
  }

  const [verified] = await db
    .update(payments)
    .set({
      status: 'verified',
      paidAt: new Date(),
    })
    .where(and(eq(payments.id, paymentRow.id), eq(payments.status, 'pending')))
    .returning();

  if (!verified) {
    const [latest] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentRow.id))
      .limit(1);
    return latest || paymentRow;
  }

  let courseLabel = '';
  if (verified.courseId) {
    const [courseRow] = await db
      .select({ courseCode: courses.courseCode, title: courses.title })
      .from(courses)
      .where(eq(courses.id, verified.courseId))
      .limit(1);
    if (courseRow) {
      courseLabel = `${courseRow.courseCode} — ${courseRow.title}`;
    }
  }

  const semLabel =
    verified.semesterNumber === 1 ? 'First Semester' : 'Second Semester';
  const unlockHeading = courseLabel
    ? `${courseLabel} Unlocked`
    : `${verified.academicLevel} ${semLabel} Unlocked`;
  const unlockBody = courseLabel
    ? `Your payment (${verified.reference}) of ₦${verified.amountNgn.toLocaleString()} has been verified. All audio lectures, video lectures, and lecture notes for ${courseLabel} (${verified.academicLevel}) are now unlocked.`
    : `Your payment (${verified.reference}) of ₦${verified.amountNgn.toLocaleString()} has been verified. All audio lectures, video lectures, and lecture notes for ${verified.academicLevel} ${semLabel} are now unlocked.`;

  await db.insert(notifications).values({
    userId: verified.userId,
    title: unlockHeading,
    message: unlockBody,
    type: 'payment',
    targetLevel: verified.academicLevel,
  });

  return verified;
}

async function reconcilePendingPaystackPaymentsForUser(
  userId: number,
  filter?: {
    sessionId?: number;
    courseId?: number;
    academicLevel?: string;
    semesterNumber?: number;
  }
): Promise<void> {
  const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!paystackKey) return;

  try {
    const conditions = [
      eq(payments.userId, userId),
      eq(payments.provider, 'Paystack'),
      eq(payments.status, 'pending'),
    ];
    if (filter?.sessionId) conditions.push(eq(payments.sessionId, filter.sessionId));
    if (filter?.courseId) conditions.push(eq(payments.courseId, filter.courseId));
    if (filter?.academicLevel) {
      conditions.push(eq(payments.academicLevel, filter.academicLevel));
    }
    if (filter?.semesterNumber) {
      conditions.push(eq(payments.semesterNumber, filter.semesterNumber));
    }

    const pendingRows = await db
      .select()
      .from(payments)
      .where(and(...conditions))
      .orderBy(desc(payments.createdAt))
      .limit(6);

    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const row of pendingRows) {
      if (row.createdAt.getTime() < sevenDaysAgo) continue;
      try {
        const ok = await verifyPaystackWithGateway(
          row.reference,
          row.amountNgn,
          paystackKey
        );
        if (ok) {
          await finalizeVerifiedPaymentRecord(row);
        }
      } catch (err) {
        console.warn(`Pending Paystack reconciliation skipped for ${row.reference}:`, err);
      }
    }
  } catch (err) {
    console.warn('Pending Paystack reconciliation failed:', err);
  }
}

app.post('/api/payments/paystack-webhook', async (req: Request, res: Response) => {
  try {
    const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    const signature = String(req.headers['x-paystack-signature'] || '').trim();
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;

    if (!paystackKey || !signature || !rawBody) {
      return res.status(401).json({ error: 'Invalid webhook signature.' });
    }

    const expectedSig = crypto
      .createHmac('sha512', paystackKey)
      .update(rawBody)
      .digest('hex');

    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return res.status(401).json({ error: 'Invalid webhook signature.' });
    }

    const eventBody = req.body as {
      event?: string;
      data?: { reference?: string; amount?: number; currency?: string; status?: string };
    };

    if (eventBody.event === 'charge.success' && eventBody.data?.reference) {
      const ref = String(eventBody.data.reference).trim();
      const [payment] = await db
        .select()
        .from(payments)
        .where(eq(payments.reference, ref))
        .limit(1);

      if (
        payment &&
        payment.status === 'pending' &&
        (!eventBody.data.currency || eventBody.data.currency === 'NGN') &&
        (eventBody.data.amount ?? 0) >= payment.amountNgn * 100
      ) {
        await finalizeVerifiedPaymentRecord(payment);
      }
    }

    res.json({ received: true });
  } catch (error) {
    console.error('Paystack webhook handling failed:', error);
    res.status(500).json({ error: 'Webhook processing error.' });
  }
});

app.get('/api/payments/history', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    await reconcilePendingPaystackPaymentsForUser(user.id);
    const sessions = await db.select().from(academicSessions);
    const sessionMap = new Map(sessions.map((s) => [s.id, s.name]));
    const rows = await db
      .select()
      .from(payments)
      .where(eq(payments.userId, user.id))
      .orderBy(desc(payments.createdAt));

    const cIds = Array.from(
      new Set(
        rows
          .map((p) => p.courseId)
          .filter((id): id is number => typeof id === 'number' && id > 0)
      )
    );
    const courseRows =
      cIds.length > 0
        ? await db
            .select({ id: courses.id, courseCode: courses.courseCode, title: courses.title })
            .from(courses)
            .where(inArray(courses.id, cIds))
        : [];
    const courseMap = new Map(courseRows.map((c) => [c.id, c]));

    res.json({
      payments: rows.map((p) => ({
        ...p,
        courseCode: p.courseId ? courseMap.get(p.courseId)?.courseCode || null : null,
        courseTitle: p.courseId ? courseMap.get(p.courseId)?.title || null : null,
        sessionName: sessionMap.get(p.sessionId) || 'Session',
      })),
    });
  } catch (error) {
    console.error('Payment history fetch failed:', error);
    res.status(500).json({ error: 'Unable to load payment history.' });
  }
});

app.post('/api/payments/initialize', paymentRateLimiter, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const {
      courseId,
      acceptedNoRefundPolicy,
    } = req.body as {
      courseId?: number;
      acceptedNoRefundPolicy?: boolean;
    };

    if (acceptedNoRefundPolicy !== true) {
      return res.status(400).json({
        error: 'You must confirm the Strict No-Refund Policy for this course before proceeding to payment.',
      });
    }
    if (user.termsAcceptedVersion !== CURRENT_LEGAL_TERMS_VERSION) {
      await db
        .update(users)
        .set({
          termsAcceptedVersion: CURRENT_LEGAL_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          termsAcceptedIp: getClientIp(req),
        })
        .where(eq(users.id, user.id));
    }

    const parsedCourseId = Number(courseId);
    if (!isValidPositiveId(parsedCourseId)) {
      return res.status(400).json({ error: 'Valid course selection is required.' });
    }

    const [course] = await db
      .select()
      .from(courses)
      .where(eq(courses.id, parsedCourseId))
      .limit(1);

    if (!course) {
      return res.status(404).json({ error: 'Course not found.' });
    }

    const accessibleLevels = getAccessibleLevelsForUser(user);
    if (!accessibleLevels.includes(course.academicLevel)) {
      return res.status(403).json({
        error: `You can only unlock courses in your current academic level (${user.academicLevel}).`,
      });
    }

    if (user.role !== 'admin') {
      const allSessions = await db
        .select()
        .from(academicSessions)
        .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
      const currentSession = allSessions.find((s) => s.isCurrent) || allSessions[0];
      const lockedSessionId = user.currentSessionId || currentSession?.id;
      if (lockedSessionId && course.sessionId !== lockedSessionId) {
        return res.status(403).json({
          error: 'You can only pay for courses in your assigned academic session.',
        });
      }
    }

    if (!course.isActive) {
      return res.status(400).json({
        error: 'This course is currently inactive and awaiting administrator activation.',
      });
    }

    // Reconcile any pending Paystack transaction for this course first so a paid user is never charged twice
    await reconcilePendingPaystackPaymentsForUser(user.id, {
      sessionId: course.sessionId,
      courseId: course.id,
    });

    const [alreadyPaid] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.userId, user.id),
          eq(payments.courseId, course.id),
          eq(payments.status, 'verified')
        )
      )
      .limit(1);

    if (alreadyPaid) {
      return res.status(409).json({
        error: 'You already have verified access for this course.',
        alreadyPaid: true,
        payment: alreadyPaid,
      });
    }

    const cleanProvider = 'Paystack';
    const reference = `PAD-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const [payment] = await db
      .insert(payments)
      .values({
        userId: user.id,
        sessionId: course.sessionId,
        courseId: course.id,
        academicLevel: course.academicLevel,
        semesterNumber: course.semesterNumber,
        amountNgn: course.priceNgn,
        reference,
        provider: cleanProvider,
        status: 'pending',
        noRefundAcceptedAt: new Date(),
      })
      .returning();

    const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (paystackKey) {
      try {
        const callbackUrl = resolvePaystackCallbackUrl(req);
        const initRes = await fetch('https://api.paystack.co/transaction/initialize', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${paystackKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: user.email,
            amount: course.priceNgn * 100,
            currency: 'NGN',
            reference,
            ...(callbackUrl ? { callback_url: callbackUrl } : {}),
            metadata: {
              userId: user.id,
              sessionId: course.sessionId,
              courseId: course.id,
              courseCode: course.courseCode,
              academicLevel: course.academicLevel,
              semesterNumber: course.semesterNumber,
              paymentScope: 'per_course',
            },
          }),
        });
        const initJson = (await initRes.json()) as {
          status?: boolean;
          data?: { authorization_url?: string };
        };
        if (initJson.status && initJson.data?.authorization_url) {
          return res.json({
            payment,
            sandboxMode: false,
            authorizationUrl: initJson.data.authorization_url,
          });
        }
      } catch (gwErr) {
        console.warn('Paystack gateway init fallback to sandbox checkout:', gwErr);
      }
    }

    res.json({
      payment,
      sandboxMode: true,
    });
  } catch (error) {
    console.error('Payment initialization failed:', error);
    res.status(500).json({ error: 'Unable to initialize course payment.' });
  }
});

app.post('/api/payments/verify', paymentRateLimiter, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const { reference } = req.body as { reference?: string };
    if (
      !reference ||
      typeof reference !== 'string' ||
      !/^(GES|PAD)-\d+-[A-F0-9]{6}$/.test(reference.trim())
    ) {
      return res.status(400).json({ error: 'Valid payment reference is required.' });
    }
    const cleanRef = reference.trim();

    const [payment] = await db
      .select()
      .from(payments)
      .where(and(eq(payments.reference, cleanRef), eq(payments.userId, user.id)))
      .limit(1);

    if (!payment) {
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    if (payment.status === 'verified') {
      return res.json({ payment });
    }

    // Always verify with Paystack server-side when configured (never trust client flags)
    const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (paystackKey) {
      const ok = await verifyPaystackWithGateway(cleanRef, payment.amountNgn, paystackKey);
      if (!ok) {
        return res.status(400).json({ error: 'Paystack payment verification failed.' });
      }
    }

    const verified = await finalizeVerifiedPaymentRecord(payment);
    res.json({ payment: verified });
  } catch (error) {
    console.error('Payment verification failed:', error);
    res.status(500).json({ error: 'Unable to verify payment.' });
  }
});

// ==================== PROTECTED MEDIA STREAMING ====================

function sendBufferWithRange(
  req: Request,
  res: Response,
  buf: Buffer,
  mimeType: string
) {
  const total = buf.length;
  const range = req.headers.range;
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const requestedEnd = parts[1]
      ? parseInt(parts[1], 10)
      : Math.min(total - 1, start + MEDIA_CHUNK_BYTES - 1);
    const end = Math.min(total - 1, requestedEnd);
    if (isNaN(start) || isNaN(end) || start < 0 || start >= total || start > end) {
      return res.status(416).end();
    }
    const slice = buf.subarray(start, end + 1);
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', slice.length);
    return res.send(slice);
  }

  res.status(200);
  res.setHeader('Content-Length', total);
  return res.send(buf);
}

app.get('/api/lectures/:id/audio', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const lectureId = Number(req.params.id);
    if (!Number.isInteger(lectureId) || lectureId <= 0) {
      return res.status(400).json({ error: 'Invalid lecture ID.' });
    }

    const [lecture] = await db
      .select()
      .from(lectures)
      .where(eq(lectures.id, lectureId))
      .limit(1);
    if (!lecture || !lecture.audioFileName) {
      return res.status(404).json({ error: 'Audio lecture not found.' });
    }

    if (user.role !== 'admin') {
      if (!isUserAllowedForLevel(user, lecture.academicLevel)) {
        return res.status(403).json({
          error: `This lecture belongs to ${lecture.academicLevel}. You can only stream ${user.academicLevel} courses.`,
        });
      }
      const hasAccess = await hasVerifiedCourseAccess({
        userId: user.id,
        sessionId: lecture.sessionId,
        courseId: lecture.courseId,
        academicLevel: lecture.academicLevel,
        semesterNumber: lecture.semesterNumber,
      });
      if (!hasAccess) {
        return res
          .status(403)
          .json({ error: 'Please pay for this course to stream or save audio lectures.' });
      }
    }

    const mimeType = lecture.audioMimeType || 'audio/wav';
    const range = req.headers.range;

    // 1. Seeded lectures: stream from disk cache or generate deterministically in memory
    if (lecture.audioFileName.startsWith('seed_')) {
      const filePath = resolveAudioPath(lecture.audioFileName);
      if (!fs.existsSync(filePath)) {
        const seedBuf = buildSeedAudioBuffer(lecture.durationSeconds || 30, 293.66);
        try {
          fs.writeFileSync(filePath, seedBuf);
        } catch {
          return sendBufferWithRange(req, res, seedBuf, mimeType);
        }
      }
      const stat = fs.statSync(filePath);
      const total = stat.size;
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, no-store');

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = Math.min(
          total - 1,
          parts[1] ? parseInt(parts[1], 10) : start + MEDIA_CHUNK_BYTES - 1
        );
        if (isNaN(start) || isNaN(end) || start < 0 || start >= total || start > end) {
          return res.status(416).end();
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', end - start + 1);
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
      res.status(200);
      res.setHeader('Content-Length', total);
      return fs.createReadStream(filePath).pipe(res);
    }

    // 2. Uploaded lectures: check PostgreSQL media_chunks first (or disk cache fallback)
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      if (isNaN(start) || start < 0) {
        return res.status(416).end();
      }
      const requestedEnd = parts[1]
        ? parseInt(parts[1], 10)
        : start + MEDIA_CHUNK_BYTES - 1;
      const cappedEnd = Math.min(requestedEnd, start + 2 * MEDIA_CHUNK_BYTES - 1);

      const rangedDb = await readMediaByteRangeFromDb(
        lecture.audioFileName,
        start,
        cappedEnd
      );
      if (rangedDb) {
        const actualEnd = start + rangedDb.slice.length - 1;
        res.setHeader('Content-Type', mimeType || rangedDb.mimeType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(206);
        res.setHeader(
          'Content-Range',
          `bytes ${start}-${actualEnd}/${rangedDb.totalSizeBytes}`
        );
        res.setHeader('Content-Length', rangedDb.slice.length);
        return res.send(rangedDb.slice);
      }
    } else {
      const dbMedia = await readMediaBufferFromDb(lecture.audioFileName);
      if (dbMedia) {
        return sendBufferWithRange(req, res, dbMedia.buffer, mimeType || dbMedia.mimeType);
      }
    }

    // 3. Fallback to local disk (and lazily backfill into PostgreSQL)
    const filePath = resolveAudioPath(lecture.audioFileName);
    if (fs.existsSync(filePath)) {
      const diskBuf = fs.readFileSync(filePath);
      try {
        await saveMediaBufferToDb(lecture.audioFileName, mimeType, diskBuf);
      } catch {
        // non-fatal backfill failure
      }
      return sendBufferWithRange(req, res, diskBuf, mimeType);
    }

    return res.status(404).json({
      error:
        'Audio file missing from persistent storage. Please ask the administrator to re-upload this lecture audio.',
    });
  } catch (error) {
    console.error('Audio stream failed:', error);
    res.status(500).json({ error: 'Unable to stream audio lecture.' });
  }
});

app.get('/api/pdfs/:id/file', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const pdfId = Number(req.params.id);
    if (!Number.isInteger(pdfId) || pdfId <= 0) {
      return res.status(400).json({ error: 'Invalid PDF ID.' });
    }

    const [pdf] = await db
      .select()
      .from(pdfMaterials)
      .where(eq(pdfMaterials.id, pdfId))
      .limit(1);
    if (!pdf) {
      return res.status(404).json({ error: 'PDF material not found.' });
    }

    if (user.role !== 'admin') {
      if (!isUserAllowedForLevel(user, pdf.academicLevel)) {
        return res.status(403).json({
          error: `This lecture note belongs to ${pdf.academicLevel}. You can only access ${user.academicLevel} materials.`,
        });
      }
      const hasAccess = await hasVerifiedCourseAccess({
        userId: user.id,
        sessionId: pdf.sessionId,
        courseId: pdf.courseId,
        academicLevel: pdf.academicLevel,
        semesterNumber: pdf.semesterNumber,
      });
      if (!hasAccess) {
        return res
          .status(403)
          .json({ error: 'Please pay for this course to access lecture notes and study materials.' });
      }
    }

    const safeTitle = pdf.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64) || 'material';
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeTitle}.pdf"`);

    if (pdf.fileName.startsWith('seed_')) {
      const filePath = resolvePdfPath(pdf.fileName);
      if (fs.existsSync(filePath)) {
        const diskBuf = fs.readFileSync(filePath);
        return sendBufferWithRange(req, res, diskBuf, 'application/pdf');
      }
      const seedBuf = buildSeedPdfBuffer(
        pdf.title,
        `${pdf.academicLevel} - ${pdf.semesterNumber === 1 ? 'First' : 'Second'} Semester`,
        [
          `Category: ${pdf.category}`,
          'Prepared for the Public Admin Lecture Platform curriculum.',
          'Review alongside the corresponding audio and video lecture topics.',
        ]
      );
      return sendBufferWithRange(req, res, seedBuf, 'application/pdf');
    }

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      if (!isNaN(start) && start >= 0) {
        const requestedEnd = parts[1]
          ? parseInt(parts[1], 10)
          : start + MEDIA_CHUNK_BYTES - 1;
        const rangedDb = await readMediaByteRangeFromDb(
          pdf.fileName,
          start,
          Math.min(requestedEnd, start + 2 * MEDIA_CHUNK_BYTES - 1)
        );
        if (rangedDb) {
          const actualEnd = start + rangedDb.slice.length - 1;
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'private, no-store');
          res.status(206);
          res.setHeader(
            'Content-Range',
            `bytes ${start}-${actualEnd}/${rangedDb.totalSizeBytes}`
          );
          res.setHeader('Content-Length', rangedDb.slice.length);
          return res.send(rangedDb.slice);
        }
      }
    } else {
      const dbPdf = await readMediaBufferFromDb(pdf.fileName);
      if (dbPdf) {
        return sendBufferWithRange(req, res, dbPdf.buffer, 'application/pdf');
      }
    }

    const filePath = resolvePdfPath(pdf.fileName);
    if (fs.existsSync(filePath)) {
      const diskBuf = fs.readFileSync(filePath);
      try {
        await saveMediaBufferToDb(pdf.fileName, 'application/pdf', diskBuf);
      } catch {
        // non-fatal backfill failure
      }
      return sendBufferWithRange(req, res, diskBuf, 'application/pdf');
    }

    return res.status(404).json({
      error:
        'PDF file missing from persistent storage. Please ask the administrator to re-upload this lecture note.',
    });
  } catch (error) {
    console.error('PDF access failed:', error);
    res.status(500).json({ error: 'Unable to open PDF material.' });
  }
});

app.get('/api/lectures/:id/video-token', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const lectureId = Number(req.params.id);
    if (!Number.isInteger(lectureId) || lectureId <= 0) {
      return res.status(400).json({ error: 'Invalid lecture ID.' });
    }

    const [lecture] = await db
      .select()
      .from(lectures)
      .where(eq(lectures.id, lectureId))
      .limit(1);
    if (!lecture || !lecture.videoFileName) {
      return res.status(404).json({ error: 'Video lecture not found.' });
    }

    if (user.role !== 'admin') {
      if (!isUserAllowedForLevel(user, lecture.academicLevel)) {
        return res.status(403).json({
          error: `This lecture belongs to ${lecture.academicLevel}. You can only watch ${user.academicLevel} courses.`,
        });
      }
      const hasAccess = await hasVerifiedCourseAccess({
        userId: user.id,
        sessionId: lecture.sessionId,
        courseId: lecture.courseId,
        academicLevel: lecture.academicLevel,
        semesterNumber: lecture.semesterNumber,
      });
      if (!hasAccess) {
        return res
          .status(403)
          .json({ error: 'Please pay for this course to stream video lectures.' });
      }
    }

    const mt = issueMediaStreamToken(user.id, lecture.id, 'video');
    res.json({
      url: `/api/lectures/${lecture.id}/video?mt=${encodeURIComponent(mt)}`,
      mimeType: lecture.videoMimeType || 'video/mp4',
      sizeBytes: lecture.videoSizeBytes || 0,
    });
  } catch (error) {
    console.error('Issue video stream token failed:', error);
    res.status(500).json({ error: 'Unable to initialize video stream.' });
  }
});

app.get('/api/lectures/:id/video', async (req: AuthRequest, res: Response) => {
  try {
    const lectureId = Number(req.params.id);
    if (!Number.isInteger(lectureId) || lectureId <= 0) {
      return res.status(400).json({ error: 'Invalid lecture ID.' });
    }

    let user: typeof users.$inferSelect | undefined;
    const rawMt = typeof req.query.mt === 'string' ? req.query.mt.trim() : '';
    if (rawMt) {
      const parsed = verifyMediaStreamToken(rawMt);
      if (!parsed || parsed.lectureId !== lectureId || parsed.kind !== 'video') {
        return res.status(401).json({ error: 'Video stream token expired or invalid.' });
      }
      const [foundUser] = await db
        .select()
        .from(users)
        .where(eq(users.id, parsed.userId))
        .limit(1);
      if (!foundUser) {
        return res.status(401).json({ error: 'Account not found.' });
      }
      user = foundUser;
    } else {
      await new Promise<void>((resolve) => {
        requireAuth(req, res, () => resolve());
      });
      if (res.headersSent) return;
      user = req.dbUser;
    }

    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const [lecture] = await db
      .select()
      .from(lectures)
      .where(eq(lectures.id, lectureId))
      .limit(1);
    if (!lecture || !lecture.videoFileName) {
      return res.status(404).json({ error: 'Video lecture not found.' });
    }

    if (user.role !== 'admin') {
      if (!isUserAllowedForLevel(user, lecture.academicLevel)) {
        return res.status(403).json({
          error: `This lecture belongs to ${lecture.academicLevel}. You can only stream ${user.academicLevel} courses.`,
        });
      }
      const hasAccess = await hasVerifiedCourseAccess({
        userId: user.id,
        sessionId: lecture.sessionId,
        courseId: lecture.courseId,
        academicLevel: lecture.academicLevel,
        semesterNumber: lecture.semesterNumber,
      });
      if (!hasAccess) {
        return res
          .status(403)
          .json({ error: 'Please pay for this course to stream video lectures.' });
      }
    }

    const mimeType = lecture.videoMimeType || 'video/mp4';
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      if (isNaN(start) || start < 0) {
        return res.status(416).end();
      }
      const requestedEnd = parts[1]
        ? parseInt(parts[1], 10)
        : start + 2 * MEDIA_CHUNK_BYTES - 1;
      const cappedEnd = Math.min(requestedEnd, start + 4 * MEDIA_CHUNK_BYTES - 1);

      const rangedDb = await readMediaByteRangeFromDb(
        lecture.videoFileName,
        start,
        cappedEnd
      );
      if (rangedDb) {
        const actualEnd = start + rangedDb.slice.length - 1;
        res.setHeader('Content-Type', mimeType || rangedDb.mimeType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(206);
        res.setHeader(
          'Content-Range',
          `bytes ${start}-${actualEnd}/${rangedDb.totalSizeBytes}`
        );
        res.setHeader('Content-Length', rangedDb.slice.length);
        return res.send(rangedDb.slice);
      }
    } else {
      const dbMedia = await readMediaBufferFromDb(lecture.videoFileName);
      if (dbMedia) {
        return sendBufferWithRange(req, res, dbMedia.buffer, mimeType || dbMedia.mimeType);
      }
    }

    const filePath = resolveVideoPath(lecture.videoFileName);
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      const total = stat.size;
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, no-store');

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = Math.min(
          total - 1,
          parts[1] ? parseInt(parts[1], 10) : start + 2 * MEDIA_CHUNK_BYTES - 1
        );
        if (isNaN(start) || isNaN(end) || start < 0 || start >= total || start > end) {
          return res.status(416).end();
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', end - start + 1);
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }

      res.status(200);
      res.setHeader('Content-Length', total);
      return fs.createReadStream(filePath).pipe(res);
    }

    return res.status(404).json({
      error:
        'Video file missing from persistent storage. Please ask the administrator to re-upload this lecture video.',
    });
  } catch (error) {
    console.error('Video stream failed:', error);
    res.status(500).json({ error: 'Unable to stream video lecture.' });
  }
});

// ==================== ADMIN ROUTES ====================

app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const allUsers = await db.select().from(users);
    const studentUsers = allUsers.filter((u) => u.role === 'student');

    const levelCounts = {
      '100 Level': studentUsers.filter((s) => s.academicLevel === '100 Level').length,
      '200 Level': studentUsers.filter((s) => s.academicLevel === '200 Level').length,
      '300 Level': studentUsers.filter((s) => s.academicLevel === '300 Level').length,
      '400 Level': studentUsers.filter((s) => s.academicLevel === '400 Level').length,
      Graduated: studentUsers.filter((s) => s.academicLevel === 'Graduated').length,
    };

    const allSessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    const currentSession = allSessions.find((s) => s.isCurrent) || allSessions[0];

    const configs = currentSession
      ? await db
          .select()
          .from(semesterConfigs)
          .where(eq(semesterConfigs.sessionId, currentSession.id))
          .orderBy(asc(semesterConfigs.academicLevel), asc(semesterConfigs.semesterNumber))
      : [];

    const allCourses = currentSession
      ? await db
          .select()
          .from(courses)
          .where(eq(courses.sessionId, currentSession.id))
          .orderBy(asc(courses.academicLevel), asc(courses.sortOrder), asc(courses.id))
      : [];
    const courseMap = new Map(allCourses.map((c) => [c.id, c]));

    const allPayments = await db
      .select()
      .from(payments)
      .orderBy(desc(payments.createdAt));

    const verifiedPayments = allPayments.filter((p) => p.status === 'verified');
    const totalRevenueNgn = verifiedPayments.reduce(
      (sum, p) => sum + p.amountNgn,
      0
    );

    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const sessionMap = new Map(allSessions.map((s) => [s.id, s.name]));

    const allLectures = await db
      .select({
        id: lectures.id,
        audioFileName: lectures.audioFileName,
        videoFileName: lectures.videoFileName,
        transcriptText: lectures.transcriptText,
      })
      .from(lectures);
    const allPdfs = await db.select({ id: pdfMaterials.id }).from(pdfMaterials);
    const allTextbooks = await db
      .select({ id: textbookImages.id })
      .from(textbookImages);
    const transcribedLecturesCount = allLectures.filter(
      (l) =>
        Boolean(l.audioFileName) &&
        !l.audioFileName!.startsWith('seed_') &&
        l.transcriptText.trim().length > 0
    ).length;

    res.json({
      stats: {
        totalStudents: studentUsers.length,
        levelCounts,
        totalVerifiedPayments: verifiedPayments.length,
        totalRevenueNgn,
        totalLectures: allLectures.length,
        totalPdfs: allPdfs.length,
        activeSemestersCount: configs.filter((c) => c.isActive).length,
        activeCoursesCount: allCourses.filter((c) => c.isActive).length,
        totalCoursesCount: allCourses.length,
        totalTextbookPages: allTextbooks.length,
        transcribedLecturesCount,
      },
      currentSession,
      sessions: allSessions,
      activeSemesters: configs.filter((c) => c.isActive),
      activeCourses: allCourses.filter((c) => c.isActive),
      recentPayments: allPayments.slice(0, 10).map((p) => ({
        ...p,
        courseCode: p.courseId ? courseMap.get(p.courseId)?.courseCode || null : null,
        courseTitle: p.courseId ? courseMap.get(p.courseId)?.title || null : null,
        studentName: userMap.get(p.userId)?.fullName || 'Student',
        studentEmail: userMap.get(p.userId)?.email || '',
        sessionName: sessionMap.get(p.sessionId) || 'Session',
      })),
    });
  } catch (error) {
    console.error('Admin overview failed:', error);
    res.status(500).json({ error: 'Unable to load administrator overview.' });
  }
});

app.get('/api/admin/sessions', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const sessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    res.json({ sessions });
  } catch (error) {
    console.error('List sessions failed:', error);
    res.status(500).json({ error: 'Unable to load academic sessions.' });
  }
});

app.post('/api/admin/sessions', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const { name, setAsCurrent } = req.body as {
      name?: string;
      setAsCurrent?: boolean;
    };
    if (!name || name.trim().length < 4) {
      return res
        .status(400)
        .json({ error: 'Academic session name is required (e.g., 2027/2028).' });
    }
    const cleanName = name.trim();
    const existing = await db
      .select()
      .from(academicSessions)
      .where(eq(academicSessions.name, cleanName))
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'This academic session already exists.' });
    }

    const [prevCurrent] = await db
      .select({ id: academicSessions.id })
      .from(academicSessions)
      .where(eq(academicSessions.isCurrent, true))
      .limit(1);

    const created = await db.transaction(async (tx) => {
      if (setAsCurrent) {
        await tx.update(academicSessions).set({ isCurrent: false });
      }
      const [sess] = await tx
        .insert(academicSessions)
        .values({
          name: cleanName,
          isCurrent: Boolean(setAsCurrent),
        })
        .returning();
      return sess;
    });

    await ensureConfigsForSession(created.id);
    await ensureCoursesForSession(created.id, prevCurrent?.id);
    if (setAsCurrent) {
      await db
        .update(users)
        .set({ currentSessionId: created.id })
        .where(eq(users.role, 'student'));
    }

    res.status(201).json({ session: created });
  } catch (error) {
    console.error('Create session failed:', error);
    res.status(500).json({ error: 'Unable to create academic session.' });
  }
});

app.patch('/api/admin/sessions/:id/activate', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const sessionId = Number(req.params.id);
    const [target] = await db
      .select()
      .from(academicSessions)
      .where(eq(academicSessions.id, sessionId))
      .limit(1);
    if (!target) {
      return res.status(404).json({ error: 'Academic session not found.' });
    }

    await db.transaction(async (tx) => {
      await tx.update(academicSessions).set({ isCurrent: false });
      await tx
        .update(academicSessions)
        .set({ isCurrent: true })
        .where(eq(academicSessions.id, sessionId));
      await tx
        .update(users)
        .set({ currentSessionId: sessionId })
        .where(eq(users.role, 'student'));
    });

    await ensureConfigsForSession(sessionId);
    await ensureCoursesForSession(sessionId);
    res.json({ ok: true });
  } catch (error) {
    console.error('Activate session failed:', error);
    res.status(500).json({ error: 'Unable to set active academic session.' });
  }
});

app.get('/api/admin/semesters', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const sessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    const current = sessions.find((s) => s.isCurrent) || sessions[0];
    const sessionId = Number(req.query.sessionId) || current?.id;
    if (!sessionId) {
      return res.json({ semesters: [] });
    }

    await ensureConfigsForSession(sessionId);
    const configs = await db
      .select()
      .from(semesterConfigs)
      .where(eq(semesterConfigs.sessionId, sessionId))
      .orderBy(asc(semesterConfigs.academicLevel), asc(semesterConfigs.semesterNumber));

    res.json({ sessionId, semesters: configs });
  } catch (error) {
    console.error('Admin semesters fetch failed:', error);
    res.status(500).json({ error: 'Unable to load semester configurations.' });
  }
});

app.patch('/api/admin/semesters/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { isActive, priceNgn, description } = req.body as {
      isActive?: boolean;
      priceNgn?: number;
      description?: string;
    };

    const [existing] = await db
      .select()
      .from(semesterConfigs)
      .where(eq(semesterConfigs.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Semester configuration not found.' });
    }

    const updates: Partial<typeof semesterConfigs.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (typeof isActive === 'boolean') {
      updates.isActive = isActive;
    }
    if (priceNgn !== undefined) {
      const parsedPrice = Math.max(0, Math.floor(Number(priceNgn)));
      if (isNaN(parsedPrice)) {
        return res.status(400).json({ error: 'Invalid semester price.' });
      }
      updates.priceNgn = parsedPrice;
    }
    if (typeof description === 'string') {
      updates.description = description.trim();
    }

    const [updated] = await db
      .update(semesterConfigs)
      .set(updates)
      .where(eq(semesterConfigs.id, id))
      .returning();

    // Notify students in that academic level when semester becomes active
    if (typeof isActive === 'boolean' && isActive && !existing.isActive) {
      const levelStudents = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.role, 'student'),
            eq(users.academicLevel, existing.academicLevel)
          )
        );

      const semLabel =
        existing.semesterNumber === 1 ? 'First Semester' : 'Second Semester';
      if (levelStudents.length > 0) {
        await db.insert(notifications).values(
          levelStudents.map((s) => ({
            userId: s.id,
            title: `${existing.academicLevel} ${semLabel} Now Open`,
            message: `${existing.academicLevel} ${semLabel} has been activated for payment (₦${updated.priceNgn.toLocaleString()}). You can now unlock its audio & video lectures and lecture notes.`,
            type: 'semester_active',
            ctaLabel: `View ${existing.academicLevel} Materials`,
            targetLevel: existing.academicLevel,
          }))
        );
      }
    }

    res.json({ semester: updated });
  } catch (error) {
    console.error('Update semester config failed:', error);
    res.status(500).json({ error: 'Unable to update semester settings.' });
  }
});

app.post('/api/admin/graduate-everyone', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const { targetSessionName, confirm } = req.body as {
      targetSessionName?: string;
      confirm?: boolean;
    };

    if (!confirm) {
      return res.status(400).json({ error: 'Explicit confirmation is required.' });
    }

    const allSessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    const currentSession = allSessions.find((s) => s.isCurrent) || allSessions[0];
    const nextName =
      targetSessionName && targetSessionName.trim().length >= 4
        ? targetSessionName.trim()
        : nextAcademicSessionName(currentSession?.name || '2026/2027');

    const result = await db.transaction(async (tx) => {
      // Find or create target session and make it current
      await tx.update(academicSessions).set({ isCurrent: false });

      let [targetSession] = await tx
        .select()
        .from(academicSessions)
        .where(eq(academicSessions.name, nextName))
        .limit(1);

      if (targetSession) {
        const [activated] = await tx
          .update(academicSessions)
          .set({ isCurrent: true })
          .where(eq(academicSessions.id, targetSession.id))
          .returning();
        targetSession = activated;
      } else {
        const [created] = await tx
          .insert(academicSessions)
          .values({ name: nextName, isCurrent: true })
          .returning();
        targetSession = created;
      }

      const activeStudents = await tx
        .select()
        .from(users)
        .where(eq(users.role, 'student'));

      const counts = {
        promotedTo200: 0,
        promotedTo300: 0,
        promotedTo400: 0,
        graduated: 0,
      };

      const promotionMap: Record<string, string> = {
        '100 Level': '200 Level',
        '200 Level': '300 Level',
        '300 Level': '400 Level',
        '400 Level': 'Graduated',
      };

      const notifBatch: Array<typeof notifications.$inferInsert> = [];

      for (const student of activeStudents) {
        const nextLevel = promotionMap[student.academicLevel];
        if (!nextLevel) {
          // Already Graduated — preserve status and update session pointer if needed
          continue;
        }

        await tx
          .update(users)
          .set({
            academicLevel: nextLevel,
            currentSessionId: targetSession.id,
          })
          .where(eq(users.id, student.id));

        if (nextLevel === 'Graduated') {
          counts.graduated += 1;
          notifBatch.push({
            userId: student.id,
            title: 'Congratulations on Your Graduation!',
            message:
              'Congratulations!\n\nYou have successfully completed your academic learning journey on the Public Admin Lecture Platform.\n\nThank you for learning with us.\n\nWe wish you success in your academic and professional future.',
            type: 'graduation',
            ctaLabel: 'View Learning Archive',
            targetLevel: '400 Level',
          });
        } else {
          if (nextLevel === '200 Level') counts.promotedTo200 += 1;
          if (nextLevel === '300 Level') counts.promotedTo300 += 1;
          if (nextLevel === '400 Level') counts.promotedTo400 += 1;

          notifBatch.push({
            userId: student.id,
            title: `Promoted to ${nextLevel}!`,
            message: `Congratulations!\n\nYou have successfully progressed from ${student.academicLevel} to ${nextLevel}.\n\nWelcome to the next stage of your academic learning journey.\n\nYour academic level has been updated successfully.\n\nYou can now proceed to your ${nextLevel} materials.`,
            type: 'promotion',
            ctaLabel: `Proceed to ${nextLevel} Materials`,
            targetLevel: nextLevel,
          });
        }
      }

      if (notifBatch.length > 0) {
        await tx.insert(notifications).values(notifBatch);
      }

      return { targetSession, counts };
    });

    await ensureConfigsForSession(result.targetSession.id);
    await ensureCoursesForSession(result.targetSession.id, currentSession?.id);

    res.json({
      session: result.targetSession,
      summary: result.counts,
    });
  } catch (error) {
    console.error('Graduate Everyone failed:', error);
    res.status(500).json({ error: 'Unable to execute bulk academic promotion.' });
  }
});

// ==================== ADMIN MULTI-COURSE MANAGEMENT ====================

app.get('/api/admin/courses', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const sessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    const current = sessions.find((s) => s.isCurrent) || sessions[0];
    const sessionId = Number(req.query.sessionId) || current?.id;
    const academicLevel =
      typeof req.query.academicLevel === 'string' &&
      ACADEMIC_LEVELS.includes(req.query.academicLevel as (typeof ACADEMIC_LEVELS)[number])
        ? req.query.academicLevel
        : undefined;

    if (!sessionId) {
      return res.json({ sessionId: null, courses: [] });
    }

    await ensureCoursesForSession(sessionId, current?.id);

    const conditions = [eq(courses.sessionId, sessionId)];
    if (academicLevel) conditions.push(eq(courses.academicLevel, academicLevel));

    const courseRows = await db
      .select()
      .from(courses)
      .where(and(...conditions))
      .orderBy(asc(courses.academicLevel), asc(courses.sortOrder), asc(courses.id));

    const lectureRows = await db
      .select({
        id: lectures.id,
        courseId: lectures.courseId,
        durationSeconds: lectures.durationSeconds,
        audioFileName: lectures.audioFileName,
        videoFileName: lectures.videoFileName,
      })
      .from(lectures)
      .where(eq(lectures.sessionId, sessionId));

    const pdfRows = await db
      .select({ id: pdfMaterials.id, courseId: pdfMaterials.courseId })
      .from(pdfMaterials)
      .where(eq(pdfMaterials.sessionId, sessionId));

    res.json({
      sessionId,
      courses: courseRows.map((c) => {
        const cLectures = lectureRows.filter((l) => l.courseId === c.id);
        const cPdfs = pdfRows.filter((p) => p.courseId === c.id);
        return {
          ...c,
          lectureCount: cLectures.length,
          audioCount: cLectures.filter((l) => Boolean(l.audioFileName)).length,
          videoCount: cLectures.filter((l) => Boolean(l.videoFileName)).length,
          pdfCount: cPdfs.length,
          totalDurationSeconds: cLectures.reduce(
            (sum, l) => sum + (l.durationSeconds || 0),
            0
          ),
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        };
      }),
    });
  } catch (error) {
    console.error('Admin courses fetch failed:', error);
    res.status(500).json({ error: 'Unable to load courses.' });
  }
});

app.post('/api/admin/courses', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const {
      sessionId,
      academicLevel,
      semesterNumber,
      courseCode,
      title,
      description,
      priceNgn,
      isActive,
    } = req.body as {
      sessionId?: number;
      academicLevel?: string;
      semesterNumber?: number;
      courseCode?: string;
      title?: string;
      description?: string;
      priceNgn?: number;
      isActive?: boolean;
    };

    const sessId = Number(sessionId);
    const cleanCode = String(courseCode || '').trim();
    const cleanTitle = String(title || '').trim();

    if (
      !isValidPositiveId(sessId) ||
      !ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number]) ||
      !cleanCode ||
      !cleanTitle
    ) {
      return res.status(400).json({
        error: 'Session, academic level, course code, and course title are required.',
      });
    }

    const parsedPrice = Math.max(0, Math.floor(Number(priceNgn ?? 1500)));
    if (isNaN(parsedPrice)) {
      return res.status(400).json({ error: 'Invalid course price.' });
    }
    const semNum = Number(semesterNumber) === 2 ? 2 : 1;

    const existingInLevel = await db
      .select({ sortOrder: courses.sortOrder })
      .from(courses)
      .where(
        and(eq(courses.sessionId, sessId), eq(courses.academicLevel, academicLevel!))
      );
    const nextOrder =
      existingInLevel.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1;

    const [created] = await db
      .insert(courses)
      .values({
        sessionId: sessId,
        academicLevel: academicLevel!,
        semesterNumber: semNum,
        courseCode: cleanCode,
        title: cleanTitle,
        description: String(description || '').trim(),
        priceNgn: parsedPrice,
        isActive: isActive !== false,
        sortOrder: nextOrder,
      })
      .returning();

    res.status(201).json({
      course: {
        ...created,
        lectureCount: 0,
        audioCount: 0,
        videoCount: 0,
        pdfCount: 0,
        totalDurationSeconds: 0,
      },
    });
  } catch (error) {
    console.error('Create course failed:', error);
    res.status(500).json({ error: 'Unable to create course.' });
  }
});

app.patch('/api/admin/courses/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid course ID.' });
    }

    const [existing] = await db
      .select()
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Course not found.' });
    }

    const {
      courseCode,
      title,
      description,
      priceNgn,
      isActive,
      semesterNumber,
      sortOrder,
    } = req.body as {
      courseCode?: string;
      title?: string;
      description?: string;
      priceNgn?: number;
      isActive?: boolean;
      semesterNumber?: number;
      sortOrder?: number;
    };

    const updates: Partial<typeof courses.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (courseCode?.trim()) updates.courseCode = courseCode.trim();
    if (title?.trim()) updates.title = title.trim();
    if (typeof description === 'string') updates.description = description.trim();
    if (priceNgn !== undefined) {
      const parsedPrice = Math.max(0, Math.floor(Number(priceNgn)));
      if (isNaN(parsedPrice)) {
        return res.status(400).json({ error: 'Invalid course price.' });
      }
      updates.priceNgn = parsedPrice;
    }
    if (typeof isActive === 'boolean') updates.isActive = isActive;
    if (semesterNumber === 1 || semesterNumber === 2) {
      updates.semesterNumber = semesterNumber;
    }
    if (sortOrder !== undefined && Number.isInteger(Number(sortOrder))) {
      updates.sortOrder = Math.max(1, Number(sortOrder));
    }

    const [updated] = await db
      .update(courses)
      .set(updates)
      .where(eq(courses.id, id))
      .returning();

    if (updates.courseCode) {
      await db
        .update(lectures)
        .set({ courseCode: updates.courseCode })
        .where(eq(lectures.courseId, id));
    }

    if (typeof isActive === 'boolean' && isActive && !existing.isActive) {
      const levelStudents = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.role, 'student'),
            eq(users.academicLevel, updated.academicLevel)
          )
        );
      if (levelStudents.length > 0) {
        await db.insert(notifications).values(
          levelStudents.map((s) => ({
            userId: s.id,
            title: `${updated.courseCode} — ${updated.title} Now Open`,
            message: `${updated.courseCode} is now active under ${updated.academicLevel} (₦${updated.priceNgn.toLocaleString()}). Pay for this course to unlock its audio & video lectures and lecture notes.`,
            type: 'course_active',
            ctaLabel: `View ${updated.academicLevel} Courses`,
            targetLevel: updated.academicLevel,
          }))
        );
      }
    }

    res.json({ course: updated });
  } catch (error) {
    console.error('Update course failed:', error);
    res.status(500).json({ error: 'Unable to update course.' });
  }
});

app.post('/api/admin/courses/reorder', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const { orderedIds } = req.body as { orderedIds?: number[] };
    if (
      !Array.isArray(orderedIds) ||
      orderedIds.length === 0 ||
      orderedIds.some((item) => !isValidPositiveId(Number(item)))
    ) {
      return res.status(400).json({ error: 'Valid orderedIds array is required.' });
    }
    await db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(courses)
          .set({ sortOrder: i + 1 })
          .where(eq(courses.id, Number(orderedIds[i])));
      }
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Reorder courses failed:', error);
    res.status(500).json({ error: 'Unable to reorder courses.' });
  }
});

app.delete('/api/admin/courses/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid course ID.' });
    }
    const [existing] = await db
      .select()
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Course not found.' });
    }

    const courseLecs = await db
      .select({
        audioFileName: lectures.audioFileName,
        videoFileName: lectures.videoFileName,
      })
      .from(lectures)
      .where(eq(lectures.courseId, id));
    const coursePdfs = await db
      .select({ fileName: pdfMaterials.fileName })
      .from(pdfMaterials)
      .where(eq(pdfMaterials.courseId, id));

    await db.delete(courses).where(eq(courses.id, id));

    for (const l of courseLecs) {
      await deleteMediaFromDbAndDisk(l.audioFileName, 'audio');
      await deleteMediaFromDbAndDisk(l.videoFileName, 'video');
    }
    for (const p of coursePdfs) {
      await deleteMediaFromDbAndDisk(p.fileName, 'pdf');
    }

    res.json({ ok: true });
  } catch (error) {
    console.error('Delete course failed:', error);
    res.status(500).json({ error: 'Unable to delete course.' });
  }
});

// Admin Chunked Media Upload (stays well below Vercel's 4.5 MB request ceiling)
app.post(
  '/api/admin/media/chunk',
  requireAuth,
  requireAdmin,
  chunkUpload.single('chunk'),
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        kind,
        fileName: rawFileName,
        chunkIndex: rawChunkIndex,
        totalChunks: rawTotalChunks,
        totalSizeBytes: rawTotalSize,
        originalName,
        mimeType: rawMimeType,
      } = req.body as Record<string, string>;

      if (kind !== 'audio' && kind !== 'video' && kind !== 'pdf' && kind !== 'image') {
        return res.status(400).json({ error: 'Invalid media kind.' });
      }

      const chunkIndex = Number(rawChunkIndex);
      const totalChunks = Number(rawTotalChunks);
      const totalSizeBytes = Number(rawTotalSize);
      const maxTotalBytes =
        kind === 'video'
          ? 150 * 1024 * 1024
          : kind === 'audio'
            ? 50 * 1024 * 1024
            : kind === 'pdf'
              ? 25 * 1024 * 1024
              : 20 * 1024 * 1024;
      const maxChunksAllowed = kind === 'video' ? 512 : 256;

      if (
        !Number.isInteger(chunkIndex) ||
        chunkIndex < 0 ||
        !Number.isInteger(totalChunks) ||
        totalChunks < 1 ||
        totalChunks > maxChunksAllowed ||
        chunkIndex >= totalChunks ||
        !Number.isInteger(totalSizeBytes) ||
        totalSizeBytes <= 0 ||
        totalSizeBytes > maxTotalBytes
      ) {
        return res.status(400).json({ error: 'Invalid upload chunk metadata.' });
      }

      if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
        return res.status(400).json({ error: 'Missing file chunk payload.' });
      }
      if (req.file.buffer.length > 2_500_000) {
        return res.status(413).json({ error: 'Chunk size exceeds safe transfer limit.' });
      }

      const cleanMime =
        (rawMimeType || '').trim() ||
        (kind === 'pdf'
          ? 'application/pdf'
          : kind === 'image'
            ? 'image/jpeg'
            : kind === 'video'
              ? 'video/mp4'
              : 'audio/mpeg');

      let safeFileName: string;
      if (rawFileName && rawFileName.trim()) {
        const candidate = path.basename(rawFileName.trim());
        const validPattern =
          kind === 'pdf'
            ? /^pdf_[a-f0-9-]+\.pdf$/i
            : kind === 'image'
              ? /^tb_[a-f0-9-]+\.[a-z0-9]{1,8}$/i
              : kind === 'video'
                ? /^video_[a-f0-9-]+\.(mp4|webm|mov|m4v|mkv|avi|ogv|3gp)$/i
                : /^upload_[a-f0-9-]+\.(mp3|wav|m4a|ogg|aac|webm|flac)$/i;
        if (!validPattern.test(candidate)) {
          return res.status(400).json({ error: 'Invalid upload file reference.' });
        }
        safeFileName = candidate;
      } else {
        if (chunkIndex !== 0) {
          return res.status(400).json({ error: 'Missing upload file reference.' });
        }
        safeFileName = buildUploadFileName(kind, originalName, cleanMime);
      }

      if (chunkIndex === 0) {
        const validSig =
          kind === 'pdf'
            ? validateUploadedPdfBuffer(req.file.buffer)
            : kind === 'image'
              ? validateUploadedImageBuffer(req.file.buffer, cleanMime, originalName)
              : kind === 'video'
                ? validateUploadedVideoBuffer(req.file.buffer)
                : validateUploadedAudioBuffer(req.file.buffer);
        if (!validSig) {
          return res.status(400).json({
            error:
              kind === 'pdf'
                ? 'Invalid PDF file signature. Please upload a genuine .pdf document.'
                : kind === 'image'
                  ? 'Selected file appears invalid or unsafe to upload as an image.'
                  : kind === 'video'
                    ? 'Invalid video file signature. Please upload a genuine MP4, WebM, MOV, M4V, MKV, or AVI video.'
                    : 'Invalid audio file signature. Please upload a genuine MP3, WAV, M4A, OGG, AAC, WebM, or FLAC file.',
          });
        }
      }

      await saveMediaChunkToDb({
        fileName: safeFileName,
        chunkIndex,
        totalChunks,
        mimeType: cleanMime,
        totalSizeBytes,
        buffer: req.file.buffer,
      });

      res.json({
        ok: true,
        fileName: safeFileName,
        chunkIndex,
        totalChunks,
      });
    } catch (error) {
      console.error('Chunk upload failed:', error);
      res.status(500).json({ error: 'Unable to store uploaded media chunk.' });
    }
  }
);

// Admin Lectures Management
app.get('/api/admin/lectures', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const sessionId = Number(req.query.sessionId);
    const courseId = Number(req.query.courseId);
    const academicLevel = typeof req.query.academicLevel === 'string' ? req.query.academicLevel : undefined;
    const semesterNumber = req.query.semesterNumber ? Number(req.query.semesterNumber) : undefined;

    const conditions = [];
    if (isValidPositiveId(courseId)) {
      conditions.push(eq(lectures.courseId, courseId));
    } else {
      if (sessionId) conditions.push(eq(lectures.sessionId, sessionId));
      if (academicLevel) conditions.push(eq(lectures.academicLevel, academicLevel));
      if (semesterNumber) conditions.push(eq(lectures.semesterNumber, semesterNumber));
    }

    const list = await db
      .select()
      .from(lectures)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(
        asc(lectures.academicLevel),
        asc(lectures.topicOrder),
        asc(lectures.id)
      );

    const nonSeedNames = Array.from(
      new Set(
        list
          .flatMap((l) => [l.audioFileName, l.videoFileName])
          .filter((n): n is string => typeof n === 'string' && n.length > 0 && !n.startsWith('seed_'))
      )
    );
    const existingDbMediaSet = await listExistingDbMediaNames(nonSeedNames);

    res.json({
      lectures: list.map((l) => {
        const hasAudio = Boolean(l.audioFileName);
        const hasVideo = Boolean(l.videoFileName);
        return {
          ...l,
          hasAudio,
          hasVideo,
          transcriptAvailable: Boolean(l.transcriptText?.trim()),
          audioMissing:
            hasAudio &&
            !l.audioFileName!.startsWith('seed_') &&
            !existingDbMediaSet.has(l.audioFileName!) &&
            !fs.existsSync(resolveAudioPath(l.audioFileName!)),
          videoMissing:
            hasVideo &&
            !l.videoFileName!.startsWith('seed_') &&
            !existingDbMediaSet.has(l.videoFileName!) &&
            !fs.existsSync(resolveVideoPath(l.videoFileName!)),
        };
      }),
    });
  } catch (error) {
    console.error('Admin lectures fetch failed:', error);
    res.status(500).json({ error: 'Unable to load lectures.' });
  }
});

app.post(
  '/api/admin/lectures',
  requireAuth,
  requireAdmin,
  lectureMultiUpload,
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        sessionId,
        courseId: rawCourseId,
        academicLevel,
        semesterNumber,
        topicTitle,
        courseCode,
        description,
        durationSeconds,
        topicOrder,
        allowOfflineDownload,
        uploadedFileName,
        uploadedAudioFileName,
        uploadedVideoFileName,
      } = req.body as Record<string, string>;

      let resolvedCourse: typeof courses.$inferSelect | undefined;
      const parsedCourseId = Number(rawCourseId);
      if (isValidPositiveId(parsedCourseId)) {
        const [foundCourse] = await db
          .select()
          .from(courses)
          .where(eq(courses.id, parsedCourseId))
          .limit(1);
        resolvedCourse = foundCourse;
      }

      const sessId = resolvedCourse?.sessionId ?? Number(sessionId);
      const targetLevel = resolvedCourse?.academicLevel ?? academicLevel;
      const semNum = resolvedCourse?.semesterNumber ?? (Number(semesterNumber) === 2 ? 2 : 1);
      const targetCourseCode = (courseCode?.trim() || resolvedCourse?.courseCode || 'PAD 101').trim();

      if (
        !Number.isInteger(sessId) ||
        !ACADEMIC_LEVELS.includes(targetLevel as (typeof ACADEMIC_LEVELS)[number]) ||
        !topicTitle?.trim()
      ) {
        return res.status(400).json({
          error: 'Course, session, academic level, and topic title are required.',
        });
      }

      if (!resolvedCourse) {
        const [matched] = await db
          .select()
          .from(courses)
          .where(
            and(
              eq(courses.sessionId, sessId),
              eq(courses.academicLevel, targetLevel),
              ilike(courses.courseCode, targetCourseCode)
            )
          )
          .limit(1);
        resolvedCourse = matched;
      }

      const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
      const uploadedAudioFile = filesMap.audioFile?.[0];
      const uploadedVideoFile = filesMap.videoFile?.[0];

      let storedAudioFileName: string | null = null;
      let storedAudioMimeType = 'audio/mpeg';
      let storedAudioSizeBytes = 0;

      const audioChunkRef = (uploadedAudioFileName || uploadedFileName || '').trim();
      if (uploadedAudioFile && uploadedAudioFile.buffer) {
        if (!validateUploadedAudioBuffer(uploadedAudioFile.buffer)) {
          return res.status(400).json({
            error: 'Invalid audio file signature. Please upload a genuine MP3, WAV, M4A, OGG, AAC, or WebM file.',
          });
        }
        storedAudioFileName = buildUploadFileName(
          'audio',
          uploadedAudioFile.originalname,
          uploadedAudioFile.mimetype
        );
        storedAudioMimeType = uploadedAudioFile.mimetype || 'audio/mpeg';
        storedAudioSizeBytes = uploadedAudioFile.buffer.length;
        await saveMediaBufferToDb(storedAudioFileName, storedAudioMimeType, uploadedAudioFile.buffer);
        try {
          fs.writeFileSync(resolveAudioPath(storedAudioFileName), uploadedAudioFile.buffer);
        } catch {
          // ephemeral disk optional cache only
        }
      } else if (
        audioChunkRef &&
        /^upload_[a-f0-9-]+\.(mp3|wav|m4a|ogg|aac|webm|flac)$/i.test(audioChunkRef)
      ) {
        const cleanFileName = path.basename(audioChunkRef);
        const meta = await getUploadedMediaMeta(cleanFileName);
        if (!meta || !meta.complete) {
          return res.status(400).json({
            error: 'Uploaded audio chunks are incomplete or missing. Please try uploading again.',
          });
        }
        const header = await readMediaByteRangeFromDb(cleanFileName, 0, 4095);
        if (!header || !validateUploadedAudioBuffer(header.slice)) {
          await deleteMediaFromDbAndDisk(cleanFileName, 'audio');
          return res.status(400).json({
            error: 'Invalid audio file signature. Please upload a genuine MP3, WAV, M4A, OGG, AAC, WebM, or FLAC file.',
          });
        }
        storedAudioFileName = cleanFileName;
        storedAudioMimeType = meta.mimeType || 'audio/mpeg';
        storedAudioSizeBytes = meta.totalSizeBytes;
      }

      let storedVideoFileName: string | null = null;
      let storedVideoMimeType = 'video/mp4';
      let storedVideoSizeBytes = 0;

      const videoChunkRef = (uploadedVideoFileName || '').trim();
      if (uploadedVideoFile && uploadedVideoFile.buffer) {
        if (!validateUploadedVideoBuffer(uploadedVideoFile.buffer)) {
          return res.status(400).json({
            error: 'Invalid video file signature. Please upload a genuine MP4, WebM, MOV, M4V, MKV, or AVI file.',
          });
        }
        storedVideoFileName = buildUploadFileName(
          'video',
          uploadedVideoFile.originalname,
          uploadedVideoFile.mimetype
        );
        storedVideoMimeType = uploadedVideoFile.mimetype || 'video/mp4';
        storedVideoSizeBytes = uploadedVideoFile.buffer.length;
        await saveMediaBufferToDb(storedVideoFileName, storedVideoMimeType, uploadedVideoFile.buffer);
        try {
          fs.writeFileSync(resolveVideoPath(storedVideoFileName), uploadedVideoFile.buffer);
        } catch {
          // ephemeral disk optional cache only
        }
      } else if (
        videoChunkRef &&
        /^video_[a-f0-9-]+\.(mp4|webm|mov|m4v|mkv|avi|ogv|3gp)$/i.test(videoChunkRef)
      ) {
        const cleanVideoName = path.basename(videoChunkRef);
        const meta = await getUploadedMediaMeta(cleanVideoName);
        if (!meta || !meta.complete) {
          return res.status(400).json({
            error: 'Uploaded video chunks are incomplete or missing. Please try uploading again.',
          });
        }
        const header = await readMediaByteRangeFromDb(cleanVideoName, 0, 4095);
        if (!header || !validateUploadedVideoBuffer(header.slice)) {
          await deleteMediaFromDbAndDisk(cleanVideoName, 'video');
          return res.status(400).json({
            error: 'Invalid video file signature. Please upload a genuine MP4, WebM, MOV, M4V, MKV, or AVI file.',
          });
        }
        storedVideoFileName = cleanVideoName;
        storedVideoMimeType = meta.mimeType || 'video/mp4';
        storedVideoSizeBytes = meta.totalSizeBytes;
      }

      if (!storedAudioFileName && !storedVideoFileName) {
        return res.status(400).json({
          error: 'Please upload an audio file, a video file, or both.',
        });
      }

      const existing = await db
        .select({ topicOrder: lectures.topicOrder })
        .from(lectures)
        .where(
          resolvedCourse
            ? eq(lectures.courseId, resolvedCourse.id)
            : and(
                eq(lectures.sessionId, sessId),
                eq(lectures.academicLevel, targetLevel),
                eq(lectures.semesterNumber, semNum)
              )
        );
      const nextOrder =
        Number(topicOrder) ||
        existing.reduce((max, item) => Math.max(max, item.topicOrder), 0) + 1;

      const [created] = await db
        .insert(lectures)
        .values({
          sessionId: sessId,
          courseId: resolvedCourse?.id ?? null,
          academicLevel: targetLevel,
          semesterNumber: semNum,
          topicOrder: nextOrder,
          courseCode: targetCourseCode,
          topicTitle: topicTitle.trim(),
          description: description?.trim() || '',
          durationSeconds: Math.max(1, Math.floor(Number(durationSeconds) || 180)),
          audioFileName: storedAudioFileName,
          audioMimeType: storedAudioMimeType,
          audioSizeBytes: storedAudioSizeBytes,
          videoFileName: storedVideoFileName,
          videoMimeType: storedVideoMimeType,
          videoSizeBytes: storedVideoSizeBytes,
          allowOfflineDownload: storedAudioFileName ? allowOfflineDownload !== 'false' : false,
          transcriptText: '',
        })
        .returning();

      if (storedAudioFileName && isGeminiConfigured()) {
        const lectureIdForTx = created.id;
        setImmediate(() => {
          ensureLectureTranscribed({
            ...created,
            transcriptText: '',
          }).catch((err) => {
            console.warn(`Background transcription skipped for lecture ${lectureIdForTx}:`, err);
          });
        });
      }

      res.status(201).json({
        lecture: {
          ...created,
          hasAudio: Boolean(created.audioFileName),
          hasVideo: Boolean(created.videoFileName),
          transcriptAvailable: false,
          audioMissing: false,
          videoMissing: false,
        },
      });
    } catch (error) {
      console.error('Upload lecture failed:', error);
      res.status(500).json({ error: 'Unable to upload lecture media.' });
    }
  }
);

app.patch(
  '/api/admin/lectures/:id',
  requireAuth,
  requireAdmin,
  lectureMultiUpload,
  async (req: AuthRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!isValidPositiveId(id)) {
        return res.status(400).json({ error: 'Invalid lecture ID.' });
      }
      const [existing] = await db
        .select()
        .from(lectures)
        .where(eq(lectures.id, id))
        .limit(1);
      if (!existing) {
        return res.status(404).json({ error: 'Lecture not found.' });
      }

      const {
        topicTitle,
        courseCode,
        description,
        durationSeconds,
        topicOrder,
        allowOfflineDownload,
        uploadedFileName,
        uploadedAudioFileName,
        uploadedVideoFileName,
        clearAudio,
        clearVideo,
      } = req.body as Record<string, string>;

      const updates: Partial<typeof lectures.$inferInsert> = {};
      if (topicTitle?.trim()) updates.topicTitle = topicTitle.trim();
      if (courseCode?.trim()) updates.courseCode = courseCode.trim();
      if (typeof description === 'string') updates.description = description.trim();
      if (durationSeconds !== undefined) {
        updates.durationSeconds = Math.max(1, Math.floor(Number(durationSeconds) || 60));
      }
      if (topicOrder !== undefined) {
        updates.topicOrder = Math.max(1, Math.floor(Number(topicOrder) || 1));
      }
      if (allowOfflineDownload !== undefined) {
        updates.allowOfflineDownload = allowOfflineDownload !== 'false';
      }

      const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
      const uploadedAudioFile = filesMap.audioFile?.[0];
      const uploadedVideoFile = filesMap.videoFile?.[0];
      const audioChunkRef = (uploadedAudioFileName || uploadedFileName || '').trim();
      const videoChunkRef = (uploadedVideoFileName || '').trim();

      let audioChanged = false;
      if (uploadedAudioFile && uploadedAudioFile.buffer) {
        if (!validateUploadedAudioBuffer(uploadedAudioFile.buffer)) {
          return res.status(400).json({
            error: 'Invalid audio file signature. Please upload a valid audio file.',
          });
        }
        const nextFileName = buildUploadFileName(
          'audio',
          uploadedAudioFile.originalname,
          uploadedAudioFile.mimetype
        );
        const nextMime = uploadedAudioFile.mimetype || 'audio/mpeg';
        await saveMediaBufferToDb(nextFileName, nextMime, uploadedAudioFile.buffer);
        try {
          fs.writeFileSync(resolveAudioPath(nextFileName), uploadedAudioFile.buffer);
        } catch {
          // ignore disk cache error
        }
        await deleteMediaFromDbAndDisk(existing.audioFileName, 'audio');
        updates.audioFileName = nextFileName;
        updates.audioMimeType = nextMime;
        updates.audioSizeBytes = uploadedAudioFile.buffer.length;
        updates.transcriptText = '';
        audioChanged = true;
      } else if (
        audioChunkRef &&
        /^upload_[a-f0-9-]+\.(mp3|wav|m4a|ogg|aac|webm|flac)$/i.test(audioChunkRef)
      ) {
        const cleanFileName = path.basename(audioChunkRef);
        const meta = await getUploadedMediaMeta(cleanFileName);
        if (!meta || !meta.complete) {
          return res.status(400).json({
            error: 'Uploaded audio chunks are incomplete. Please try uploading again.',
          });
        }
        const header = await readMediaByteRangeFromDb(cleanFileName, 0, 4095);
        if (!header || !validateUploadedAudioBuffer(header.slice)) {
          await deleteMediaFromDbAndDisk(cleanFileName, 'audio');
          return res.status(400).json({
            error: 'Invalid audio file signature. Please upload a valid audio file.',
          });
        }
        await deleteMediaFromDbAndDisk(existing.audioFileName, 'audio');
        updates.audioFileName = cleanFileName;
        updates.audioMimeType = meta.mimeType || 'audio/mpeg';
        updates.audioSizeBytes = meta.totalSizeBytes;
        updates.transcriptText = '';
        audioChanged = true;
      } else if (clearAudio === 'true' && existing.audioFileName) {
        await deleteMediaFromDbAndDisk(existing.audioFileName, 'audio');
        updates.audioFileName = null;
        updates.audioSizeBytes = 0;
        updates.transcriptText = '';
      }

      if (uploadedVideoFile && uploadedVideoFile.buffer) {
        if (!validateUploadedVideoBuffer(uploadedVideoFile.buffer)) {
          return res.status(400).json({
            error: 'Invalid video file signature. Please upload a valid video file.',
          });
        }
        const nextVideoName = buildUploadFileName(
          'video',
          uploadedVideoFile.originalname,
          uploadedVideoFile.mimetype
        );
        const nextVideoMime = uploadedVideoFile.mimetype || 'video/mp4';
        await saveMediaBufferToDb(nextVideoName, nextVideoMime, uploadedVideoFile.buffer);
        try {
          fs.writeFileSync(resolveVideoPath(nextVideoName), uploadedVideoFile.buffer);
        } catch {
          // ignore disk cache error
        }
        await deleteMediaFromDbAndDisk(existing.videoFileName, 'video');
        updates.videoFileName = nextVideoName;
        updates.videoMimeType = nextVideoMime;
        updates.videoSizeBytes = uploadedVideoFile.buffer.length;
      } else if (
        videoChunkRef &&
        /^video_[a-f0-9-]+\.(mp4|webm|mov|m4v|mkv|avi|ogv|3gp)$/i.test(videoChunkRef)
      ) {
        const cleanVideoName = path.basename(videoChunkRef);
        const meta = await getUploadedMediaMeta(cleanVideoName);
        if (!meta || !meta.complete) {
          return res.status(400).json({
            error: 'Uploaded video chunks are incomplete. Please try uploading again.',
          });
        }
        const header = await readMediaByteRangeFromDb(cleanVideoName, 0, 4095);
        if (!header || !validateUploadedVideoBuffer(header.slice)) {
          await deleteMediaFromDbAndDisk(cleanVideoName, 'video');
          return res.status(400).json({
            error: 'Invalid video file signature. Please upload a valid video file.',
          });
        }
        await deleteMediaFromDbAndDisk(existing.videoFileName, 'video');
        updates.videoFileName = cleanVideoName;
        updates.videoMimeType = meta.mimeType || 'video/mp4';
        updates.videoSizeBytes = meta.totalSizeBytes;
      } else if (clearVideo === 'true' && existing.videoFileName) {
        await deleteMediaFromDbAndDisk(existing.videoFileName, 'video');
        updates.videoFileName = null;
        updates.videoSizeBytes = 0;
      }

      const finalHasAudio =
        updates.audioFileName !== undefined
          ? Boolean(updates.audioFileName)
          : Boolean(existing.audioFileName);
      const finalHasVideo =
        updates.videoFileName !== undefined
          ? Boolean(updates.videoFileName)
          : Boolean(existing.videoFileName);

      if (!finalHasAudio && !finalHasVideo) {
        return res.status(400).json({
          error: 'Each lecture must keep at least an audio file or a video file.',
        });
      }

      const [updated] = await db
        .update(lectures)
        .set(updates)
        .where(eq(lectures.id, id))
        .returning();

      if (audioChanged && updated.audioFileName && isGeminiConfigured()) {
        setImmediate(() => {
          ensureLectureTranscribed({
            ...updated,
            transcriptText: '',
          }).catch((err) => {
            console.warn(`Background re-transcription skipped for lecture ${updated.id}:`, err);
          });
        });
      }

      const nonSeedMediaToCheck = [updated.audioFileName, updated.videoFileName].filter(
        (n): n is string => typeof n === 'string' && n.length > 0 && !n.startsWith('seed_')
      );
      const updatedDbSet = await listExistingDbMediaNames(nonSeedMediaToCheck);
      const hasAudio = Boolean(updated.audioFileName);
      const hasVideo = Boolean(updated.videoFileName);
      const updatedAudioMissing =
        hasAudio &&
        !updated.audioFileName!.startsWith('seed_') &&
        !updatedDbSet.has(updated.audioFileName!) &&
        !fs.existsSync(resolveAudioPath(updated.audioFileName!));
      const updatedVideoMissing =
        hasVideo &&
        !updated.videoFileName!.startsWith('seed_') &&
        !updatedDbSet.has(updated.videoFileName!) &&
        !fs.existsSync(resolveVideoPath(updated.videoFileName!));

      res.json({
        lecture: {
          ...updated,
          hasAudio,
          hasVideo,
          transcriptAvailable: Boolean(updated.transcriptText?.trim()),
          audioMissing: updatedAudioMissing,
          videoMissing: updatedVideoMissing,
        },
      });
    } catch (error) {
      console.error('Update lecture failed:', error);
      res.status(500).json({ error: 'Unable to update lecture.' });
    }
  }
);

app.post('/api/admin/lectures/:id/transcribe', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid lecture ID.' });
    }
    const [existing] = await db
      .select()
      .from(lectures)
      .where(eq(lectures.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Lecture not found.' });
    }
    if (!existing.audioFileName || existing.audioFileName.startsWith('seed_')) {
      return res.status(400).json({ error: 'Please upload a real audio file for this lecture before indexing.' });
    }
    const transcriptText = await ensureLectureTranscribed({
      ...existing,
      transcriptText: '',
    });
    res.json({
      ok: true,
      transcriptAvailable: Boolean(transcriptText.trim()),
      preview: transcriptText.slice(0, 240),
    });
  } catch (error) {
    console.error('Transcribe lecture failed:', error);
    res.status(500).json({ error: 'Unable to listen and transcribe this lecture audio.' });
  }
});

app.post('/api/admin/lectures/reorder', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const { orderedIds } = req.body as { orderedIds?: number[] };
    if (
      !Array.isArray(orderedIds) ||
      orderedIds.length === 0 ||
      orderedIds.some((item) => !isValidPositiveId(Number(item)))
    ) {
      return res.status(400).json({ error: 'Valid orderedIds array is required.' });
    }

    await db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(lectures)
          .set({ topicOrder: i + 1 })
          .where(eq(lectures.id, Number(orderedIds[i])));
      }
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Reorder lectures failed:', error);
    res.status(500).json({ error: 'Unable to reorder topics.' });
  }
});

app.delete('/api/admin/lectures/missing', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const sessionId = Number(req.query.sessionId);
    const academicLevel = typeof req.query.academicLevel === 'string' ? req.query.academicLevel : undefined;
    const semesterNumber = req.query.semesterNumber ? Number(req.query.semesterNumber) : undefined;

    const conditions = [];
    if (isValidPositiveId(sessionId)) conditions.push(eq(lectures.sessionId, sessionId));
    if (academicLevel) conditions.push(eq(lectures.academicLevel, academicLevel));
    if (semesterNumber === 1 || semesterNumber === 2) {
      conditions.push(eq(lectures.semesterNumber, semesterNumber));
    }

    const list = await db
      .select()
      .from(lectures)
      .where(conditions.length > 0 ? and(...conditions) : undefined);

    const nonSeedNames = Array.from(
      new Set(
        list
          .flatMap((l) => [l.audioFileName, l.videoFileName])
          .filter((n): n is string => typeof n === 'string' && n.length > 0 && !n.startsWith('seed_'))
      )
    );
    const existingDbMediaSet = await listExistingDbMediaNames(nonSeedNames);

    const missingIds = list
      .filter((l) => {
        const audioBroken =
          Boolean(l.audioFileName) &&
          !l.audioFileName!.startsWith('seed_') &&
          !existingDbMediaSet.has(l.audioFileName!) &&
          !fs.existsSync(resolveAudioPath(l.audioFileName!));
        const videoBroken =
          Boolean(l.videoFileName) &&
          !l.videoFileName!.startsWith('seed_') &&
          !existingDbMediaSet.has(l.videoFileName!) &&
          !fs.existsSync(resolveVideoPath(l.videoFileName!));
        const hasAnyMedia = Boolean(l.audioFileName) || Boolean(l.videoFileName);
        return !hasAnyMedia || audioBroken || videoBroken;
      })
      .map((l) => l.id);

    if (missingIds.length > 0) {
      await db.delete(lectures).where(inArray(lectures.id, missingIds));
    }

    res.json({ ok: true, deletedCount: missingIds.length });
  } catch (error) {
    console.error('Cleanup missing lectures failed:', error);
    res.status(500).json({ error: 'Unable to remove missing lectures.' });
  }
});

app.delete('/api/admin/lectures/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid lecture ID.' });
    }
    const [existing] = await db
      .select()
      .from(lectures)
      .where(eq(lectures.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Lecture not found.' });
    }

    await db.delete(lectures).where(eq(lectures.id, id));
    await deleteMediaFromDbAndDisk(existing.audioFileName, 'audio');
    await deleteMediaFromDbAndDisk(existing.videoFileName, 'video');
    res.json({ ok: true });
  } catch (error) {
    console.error('Delete lecture failed:', error);
    res.status(500).json({ error: 'Unable to delete lecture.' });
  }
});

// Admin PDF Management
app.get('/api/admin/pdfs', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const sessionId = Number(req.query.sessionId);
    const courseId = Number(req.query.courseId);
    const academicLevel = typeof req.query.academicLevel === 'string' ? req.query.academicLevel : undefined;
    const semesterNumber = req.query.semesterNumber ? Number(req.query.semesterNumber) : undefined;

    const conditions = [];
    if (isValidPositiveId(courseId)) {
      conditions.push(eq(pdfMaterials.courseId, courseId));
    } else {
      if (sessionId) conditions.push(eq(pdfMaterials.sessionId, sessionId));
      if (academicLevel) conditions.push(eq(pdfMaterials.academicLevel, academicLevel));
      if (semesterNumber) conditions.push(eq(pdfMaterials.semesterNumber, semesterNumber));
    }

    const list = await db
      .select()
      .from(pdfMaterials)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(pdfMaterials.academicLevel), asc(pdfMaterials.id));

    res.json({ pdfs: list });
  } catch (error) {
    console.error('Admin PDFs fetch failed:', error);
    res.status(500).json({ error: 'Unable to load PDF materials.' });
  }
});

app.post(
  '/api/admin/pdfs',
  requireAuth,
  requireAdmin,
  pdfUpload.single('pdfFile'),
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        sessionId,
        courseId: rawCourseId,
        academicLevel,
        semesterNumber,
        lectureId,
        title,
        category,
        uploadedFileName,
      } = req.body as Record<string, string>;

      let resolvedCourse: typeof courses.$inferSelect | undefined;
      const parsedCourseId = Number(rawCourseId);
      if (isValidPositiveId(parsedCourseId)) {
        const [foundCourse] = await db
          .select()
          .from(courses)
          .where(eq(courses.id, parsedCourseId))
          .limit(1);
        resolvedCourse = foundCourse;
      }

      const sessId = resolvedCourse?.sessionId ?? Number(sessionId);
      const targetLevel = resolvedCourse?.academicLevel ?? academicLevel;
      const semNum = resolvedCourse?.semesterNumber ?? (Number(semesterNumber) === 2 ? 2 : 1);

      if (
        !Number.isInteger(sessId) ||
        !ACADEMIC_LEVELS.includes(targetLevel as (typeof ACADEMIC_LEVELS)[number]) ||
        !title?.trim()
      ) {
        return res
          .status(400)
          .json({ error: 'Course, session, level, and PDF title are required.' });
      }

      let storedFileName: string;
      let storedSizeBytes: number;

      if (req.file && req.file.buffer) {
        if (!validateUploadedPdfBuffer(req.file.buffer)) {
          return res.status(400).json({
            error: 'Invalid PDF file signature. Please upload a genuine .pdf document.',
          });
        }
        storedFileName = buildUploadFileName('pdf', req.file.originalname, req.file.mimetype);
        storedSizeBytes = req.file.buffer.length;
        await saveMediaBufferToDb(storedFileName, 'application/pdf', req.file.buffer);
        try {
          fs.writeFileSync(resolvePdfPath(storedFileName), req.file.buffer);
        } catch {
          // ephemeral disk optional cache only
        }
      } else if (uploadedFileName && /^pdf_[a-f0-9-]+\.pdf$/i.test(uploadedFileName.trim())) {
        const cleanFileName = path.basename(uploadedFileName.trim());
        const meta = await getUploadedMediaMeta(cleanFileName);
        if (!meta || !meta.complete) {
          return res.status(400).json({
            error: 'Uploaded PDF chunks are incomplete or missing. Please try uploading again.',
          });
        }
        const header = await readMediaByteRangeFromDb(cleanFileName, 0, 7);
        if (!header || !validateUploadedPdfBuffer(header.slice)) {
          await deleteMediaFromDbAndDisk(cleanFileName, 'pdf');
          return res.status(400).json({
            error: 'Invalid PDF file signature. Please upload a genuine .pdf document.',
          });
        }
        storedFileName = cleanFileName;
        storedSizeBytes = meta.totalSizeBytes;
      } else {
        return res.status(400).json({ error: 'Please select a PDF file to upload.' });
      }

      const [created] = await db
        .insert(pdfMaterials)
        .values({
          sessionId: sessId,
          courseId: resolvedCourse?.id ?? null,
          academicLevel: targetLevel,
          semesterNumber: semNum,
          lectureId: lectureId ? Number(lectureId) : null,
          title: title.trim(),
          category: category?.trim() || 'Lecture Note',
          fileName: storedFileName,
          fileSizeBytes: storedSizeBytes,
        })
        .returning();

      res.status(201).json({ pdf: created });
    } catch (error) {
      console.error('Upload PDF failed:', error);
      res.status(500).json({ error: 'Unable to upload PDF material.' });
    }
  }
);

app.patch(
  '/api/admin/pdfs/:id',
  requireAuth,
  requireAdmin,
  pdfUpload.single('pdfFile'),
  async (req: AuthRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!isValidPositiveId(id)) {
        return res.status(400).json({ error: 'Invalid PDF material ID.' });
      }
      const [existing] = await db
        .select()
        .from(pdfMaterials)
        .where(eq(pdfMaterials.id, id))
        .limit(1);
      if (!existing) {
        return res.status(404).json({ error: 'PDF material not found.' });
      }

      const { title, category, lectureId, uploadedFileName } = req.body as Record<string, string>;
      const updates: Partial<typeof pdfMaterials.$inferInsert> = {};
      if (title?.trim()) updates.title = title.trim();
      if (category?.trim()) updates.category = category.trim();
      if (lectureId !== undefined) {
        updates.lectureId = lectureId ? Number(lectureId) : null;
      }

      if (req.file && req.file.buffer) {
        if (!validateUploadedPdfBuffer(req.file.buffer)) {
          return res.status(400).json({
            error: 'Invalid PDF file signature. Please upload a genuine .pdf document.',
          });
        }
        const nextFileName = buildUploadFileName('pdf', req.file.originalname, req.file.mimetype);
        await saveMediaBufferToDb(nextFileName, 'application/pdf', req.file.buffer);
        try {
          fs.writeFileSync(resolvePdfPath(nextFileName), req.file.buffer);
        } catch {
          // ignore
        }
        await deleteMediaFromDbAndDisk(existing.fileName, 'pdf');
        updates.fileName = nextFileName;
        updates.fileSizeBytes = req.file.buffer.length;
      } else if (uploadedFileName && /^pdf_[a-f0-9-]+\.pdf$/i.test(uploadedFileName.trim())) {
        const cleanFileName = path.basename(uploadedFileName.trim());
        const meta = await getUploadedMediaMeta(cleanFileName);
        if (!meta || !meta.complete) {
          return res.status(400).json({
            error: 'Uploaded PDF chunks are incomplete or missing. Please try uploading again.',
          });
        }
        const header = await readMediaByteRangeFromDb(cleanFileName, 0, 7);
        if (!header || !validateUploadedPdfBuffer(header.slice)) {
          await deleteMediaFromDbAndDisk(cleanFileName, 'pdf');
          return res.status(400).json({
            error: 'Invalid PDF file signature. Please upload a genuine .pdf document.',
          });
        }
        await deleteMediaFromDbAndDisk(existing.fileName, 'pdf');
        updates.fileName = cleanFileName;
        updates.fileSizeBytes = meta.totalSizeBytes;
      }

      const [updated] = await db
        .update(pdfMaterials)
        .set(updates)
        .where(eq(pdfMaterials.id, id))
        .returning();

      res.json({ pdf: updated });
    } catch (error) {
      console.error('Update PDF failed:', error);
      res.status(500).json({ error: 'Unable to update PDF material.' });
    }
  }
);

app.delete('/api/admin/pdfs/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid PDF material ID.' });
    }
    const [existing] = await db
      .select()
      .from(pdfMaterials)
      .where(eq(pdfMaterials.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'PDF material not found.' });
    }

    await db.delete(pdfMaterials).where(eq(pdfMaterials.id, id));
    await deleteMediaFromDbAndDisk(existing.fileName, 'pdf');
    res.json({ ok: true });
  } catch (error) {
    console.error('Delete PDF failed:', error);
    res.status(500).json({ error: 'Unable to delete PDF material.' });
  }
});

// Admin Student Management
app.get('/api/admin/students', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const level = typeof req.query.level === 'string' ? req.query.level.trim() : '';

    const conditions = [eq(users.role, 'student')];
    if (level && level !== 'ALL') {
      conditions.push(eq(users.academicLevel, level));
    }
    if (search) {
      conditions.push(
        or(ilike(users.fullName, `%${search}%`), ilike(users.email, `%${search}%`))!
      );
    }

    const students = await db
      .select()
      .from(users)
      .where(and(...conditions))
      .orderBy(desc(users.createdAt));

    const studentIds = students.map((s) => s.id);
    const allPayments =
      studentIds.length > 0
        ? await db
            .select()
            .from(payments)
            .where(inArray(payments.userId, studentIds))
        : [];
    const allProgress =
      studentIds.length > 0
        ? await db
            .select()
            .from(lectureProgress)
            .where(inArray(lectureProgress.userId, studentIds))
        : [];

    res.json({
      students: students.map((s) => {
        const sPayments = allPayments.filter(
          (p) => p.userId === s.id && p.status === 'verified'
        );
        const sProg = allProgress.filter((p) => p.userId === s.id);
        const paidCoursesCount = new Set(
          sPayments
            .map((p) => p.courseId)
            .filter((cid): cid is number => typeof cid === 'number' && cid > 0)
        ).size;
        return {
          ...sanitizeUser(s),
          purchasedCoursesCount: paidCoursesCount || sPayments.length,
          totalPaidNgn: sPayments.reduce((sum, p) => sum + p.amountNgn, 0),
          completedLecturesCount: sProg.filter((p) => p.status === 'completed').length,
        };
      }),
    });
  } catch (error) {
    console.error('List students failed:', error);
    res.status(500).json({ error: 'Unable to load registered students.' });
  }
});

app.get('/api/admin/students/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [student] = await db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    if (!student) {
      return res.status(404).json({ error: 'Student not found.' });
    }

    const sessions = await db.select().from(academicSessions);
    const sessionMap = new Map(sessions.map((s) => [s.id, s.name]));

    const studentPayments = await db
      .select()
      .from(payments)
      .where(eq(payments.userId, id))
      .orderBy(desc(payments.createdAt));

    const pCourseIds = Array.from(
      new Set(
        studentPayments
          .map((p) => p.courseId)
          .filter((cid): cid is number => typeof cid === 'number' && cid > 0)
      )
    );
    const pCourses =
      pCourseIds.length > 0
        ? await db
            .select({ id: courses.id, courseCode: courses.courseCode, title: courses.title })
            .from(courses)
            .where(inArray(courses.id, pCourseIds))
        : [];
    const pCourseMap = new Map(pCourses.map((c) => [c.id, c]));

    const studentProgress = await db
      .select({
        lectureId: lectureProgress.lectureId,
        status: lectureProgress.status,
        positionSeconds: lectureProgress.positionSeconds,
        updatedAt: lectureProgress.updatedAt,
        topicTitle: lectures.topicTitle,
        academicLevel: lectures.academicLevel,
        semesterNumber: lectures.semesterNumber,
      })
      .from(lectureProgress)
      .innerJoin(lectures, eq(lectureProgress.lectureId, lectures.id))
      .where(eq(lectureProgress.userId, id));

    res.json({
      student: sanitizeUser(student),
      payments: studentPayments.map((p) => ({
        ...p,
        courseCode: p.courseId ? pCourseMap.get(p.courseId)?.courseCode || null : null,
        courseTitle: p.courseId ? pCourseMap.get(p.courseId)?.title || null : null,
        sessionName: sessionMap.get(p.sessionId) || 'Session',
      })),
      progress: studentProgress,
    });
  } catch (error) {
    console.error('Student detail failed:', error);
    res.status(500).json({ error: 'Unable to load student details.' });
  }
});

app.post('/api/admin/students/:id/grant-access', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const studentId = Number(req.params.id);
    const { courseId, sessionId, academicLevel, semesterNumber } = req.body as {
      courseId?: number;
      sessionId?: number;
      academicLevel?: string;
      semesterNumber?: number;
    };

    const [student] = await db
      .select()
      .from(users)
      .where(eq(users.id, studentId))
      .limit(1);
    if (!student) {
      return res.status(404).json({ error: 'Student not found.' });
    }

    const parsedCourseId = Number(courseId);
    if (isValidPositiveId(parsedCourseId)) {
      const [course] = await db
        .select()
        .from(courses)
        .where(eq(courses.id, parsedCourseId))
        .limit(1);
      if (!course) {
        return res.status(404).json({ error: 'Course not found.' });
      }

      const [existing] = await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.userId, studentId),
            eq(payments.courseId, course.id),
            eq(payments.status, 'verified')
          )
        )
        .limit(1);
      if (existing) {
        return res.json({ payment: existing });
      }

      const [granted] = await db
        .insert(payments)
        .values({
          userId: studentId,
          sessionId: course.sessionId,
          courseId: course.id,
          academicLevel: course.academicLevel,
          semesterNumber: course.semesterNumber,
          amountNgn: course.priceNgn,
          reference: `ADM-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          provider: 'Admin Grant',
          status: 'verified',
          paidAt: new Date(),
        })
        .returning();

      await db.insert(notifications).values({
        userId: studentId,
        title: `${course.courseCode} — ${course.title} Access Granted`,
        message: `An administrator granted your account access to ${course.courseCode} (${course.academicLevel}) audio & video lectures and lecture notes.`,
        type: 'payment',
        targetLevel: course.academicLevel,
      });

      return res.status(201).json({ payment: granted });
    }

    const sessId = Number(sessionId);
    const semNum = Number(semesterNumber);
    if (
      !Number.isInteger(sessId) ||
      !ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number]) ||
      (semNum !== 1 && semNum !== 2)
    ) {
      return res.status(400).json({ error: 'Valid semester selection is required.' });
    }

    const [existing] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.userId, studentId),
          eq(payments.sessionId, sessId),
          eq(payments.academicLevel, academicLevel!),
          eq(payments.semesterNumber, semNum),
          isNull(payments.courseId),
          eq(payments.status, 'verified')
        )
      )
      .limit(1);
    if (existing) {
      return res.json({ payment: existing });
    }

    await ensureConfigsForSession(sessId);
    const [cfg] = await db
      .select()
      .from(semesterConfigs)
      .where(
        and(
          eq(semesterConfigs.sessionId, sessId),
          eq(semesterConfigs.academicLevel, academicLevel!),
          eq(semesterConfigs.semesterNumber, semNum)
        )
      )
      .limit(1);

    const [granted] = await db
      .insert(payments)
      .values({
        userId: studentId,
        sessionId: sessId,
        courseId: null,
        academicLevel: academicLevel!,
        semesterNumber: semNum,
        amountNgn: cfg?.priceNgn ?? 0,
        reference: `ADM-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        provider: 'Admin Grant',
        status: 'verified',
        paidAt: new Date(),
      })
      .returning();

    await db.insert(notifications).values({
      userId: studentId,
      title: `${academicLevel} ${semNum === 1 ? 'First' : 'Second'} Semester Access Granted`,
      message: `An administrator granted your account full semester access to all ${academicLevel} ${
        semNum === 1 ? 'First Semester' : 'Second Semester'
      } courses, audio & video lectures, and lecture notes.`,
      type: 'payment',
      targetLevel: academicLevel!,
    });

    res.status(201).json({ payment: granted });
  } catch (error) {
    console.error('Grant semester access failed:', error);
    res.status(500).json({ error: 'Unable to grant full semester access.' });
  }
});

app.post('/api/admin/students/:id/reset-code', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const studentId = Number(req.params.id);
    const [student] = await db
      .select()
      .from(users)
      .where(eq(users.id, studentId))
      .limit(1);
    if (!student) {
      return res.status(404).json({ error: 'Student not found.' });
    }

    const code = String(crypto.randomInt(100000, 999999));
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await db
      .update(users)
      .set({ resetTokenHash: codeHash, resetExpiresAt: expiresAt })
      .where(eq(users.id, student.id));

    res.json({ code, expiresAt });
  } catch (error) {
    console.error('Issue reset code failed:', error);
    res.status(500).json({ error: 'Unable to issue password reset code.' });
  }
});

app.post('/api/admin/notifications/broadcast', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const { targetLevel, title, message } = req.body as {
      targetLevel?: string;
      title?: string;
      message?: string;
    };

    if (!title?.trim() || !message?.trim()) {
      return res.status(400).json({ error: 'Notification title and message are required.' });
    }

    const conditions = [eq(users.role, 'student')];
    if (targetLevel && targetLevel !== 'ALL') {
      conditions.push(eq(users.academicLevel, targetLevel));
    }

    const recipients = await db
      .select({ id: users.id })
      .from(users)
      .where(and(...conditions));

    if (recipients.length > 0) {
      await db.insert(notifications).values(
        recipients.map((r) => ({
          userId: r.id,
          title: title.trim(),
          message: message.trim(),
          type: 'info',
          targetLevel: targetLevel && targetLevel !== 'ALL' ? targetLevel : null,
        }))
      );
    }

    res.json({ sentCount: recipients.length });
  } catch (error) {
    console.error('Broadcast notification failed:', error);
    res.status(500).json({ error: 'Unable to send notification.' });
  }
});

app.get('/api/admin/payments', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const allPayments = await db
      .select()
      .from(payments)
      .orderBy(desc(payments.createdAt));
    const allUsers = await db.select().from(users);
    const allSessions = await db.select().from(academicSessions);
    const allCourses = await db
      .select({ id: courses.id, courseCode: courses.courseCode, title: courses.title })
      .from(courses);

    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const sessionMap = new Map(allSessions.map((s) => [s.id, s.name]));
    const courseMap = new Map(allCourses.map((c) => [c.id, c]));

    res.json({
      payments: allPayments.map((p) => ({
        ...p,
        courseCode: p.courseId ? courseMap.get(p.courseId)?.courseCode || null : null,
        courseTitle: p.courseId ? courseMap.get(p.courseId)?.title || null : null,
        studentName: userMap.get(p.userId)?.fullName || 'Student',
        studentEmail: userMap.get(p.userId)?.email || '',
        sessionName: sessionMap.get(p.sessionId) || 'Session',
      })),
    });
  } catch (error) {
    console.error('Admin payments fetch failed:', error);
    res.status(500).json({ error: 'Unable to load payment records.' });
  }
});

// ==================== CBT EXAM HELPERS & ROUTES ====================

const VALID_CBT_OPTIONS = new Set<CbtOptionLetter>(['A', 'B', 'C', 'D', 'E']);

function shuffleQuestionIdsCrypto(ids: number[]): number[] {
  const arr = [...ids];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function safeParseJsonObject(raw: string): Record<string, CbtOptionLetter> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, CbtOptionLetter> = {};
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        const letter = String(v).toUpperCase() as CbtOptionLetter;
        if (VALID_CBT_OPTIONS.has(letter)) {
          out[k] = letter;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

function safeParseNumberArray(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((x) => Number(x))
      .filter((x) => Number.isInteger(x) && x > 0);
  } catch {
    return [];
  }
}

async function finalizeAttemptOnServer(
  attempt: typeof cbtAttempts.$inferSelect,
  exam: typeof cbtExams.$inferSelect,
  overrideAnswers?: Record<string, CbtOptionLetter>
) {
  if (attempt.status === 'submitted') {
    return attempt;
  }

  const questionOrder = safeParseNumberArray(attempt.questionOrderJson);
  const storedAnswers = safeParseJsonObject(attempt.answersJson);
  const mergedAnswers: Record<string, CbtOptionLetter> = { ...storedAnswers };

  const withinSubmissionWindow = Date.now() <= attempt.expiresAt.getTime() + 15_000;
  if (
    overrideAnswers &&
    typeof overrideAnswers === 'object' &&
    !Array.isArray(overrideAnswers) &&
    withinSubmissionWindow
  ) {
    const validIdSet = new Set(questionOrder.map((id) => String(id)));
    for (const [qId, letter] of Object.entries(overrideAnswers)) {
      if (
        Object.prototype.hasOwnProperty.call(overrideAnswers, qId) &&
        validIdSet.has(qId) &&
        VALID_CBT_OPTIONS.has(letter)
      ) {
        mergedAnswers[qId] = letter;
      }
    }
  }

  const questionsRows =
    questionOrder.length > 0
      ? await db
          .select()
          .from(cbtQuestions)
          .where(inArray(cbtQuestions.id, questionOrder))
      : await db
          .select()
          .from(cbtQuestions)
          .where(eq(cbtQuestions.examId, exam.id));

  const qMap = new Map(questionsRows.map((q) => [q.id, q]));
  const totalQuestions = questionOrder.length > 0 ? questionOrder.length : questionsRows.length;

  let score = 0;
  for (const qId of questionOrder.length > 0
    ? questionOrder
    : questionsRows.map((q) => q.id)) {
    const q = qMap.get(qId);
    if (!q) continue;
    const picked = mergedAnswers[String(qId)];
    if (picked && picked === q.correctOption) {
      score += 1;
    }
  }

  const percentage =
    totalQuestions > 0 ? Math.round((score / totalQuestions) * 100) : 0;
  const passed = percentage >= exam.passMarkPercent;
  const now = new Date();

  const [updated] = await db
    .update(cbtAttempts)
    .set({
      answersJson: JSON.stringify(mergedAnswers),
      status: 'submitted',
      score,
      totalQuestions,
      percentage,
      passed,
      submittedAt: now,
    })
    .where(eq(cbtAttempts.id, attempt.id))
    .returning();

  return updated;
}

// Student: Start or resume a CBT exam (questions scattered per student using CSPRNG Fisher-Yates)
app.post('/api/student/cbt/start', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const user = req.dbUser!;
    const { courseId, sessionId, academicLevel, semesterNumber, retake } = req.body as {
      courseId?: number;
      sessionId?: number;
      academicLevel?: string;
      semesterNumber?: number;
      retake?: boolean;
    };
    const isRetake = Boolean(retake);

    let courseMeta: typeof courses.$inferSelect | undefined;
    const parsedCourseId = Number(courseId);
    if (isValidPositiveId(parsedCourseId)) {
      const [found] = await db
        .select()
        .from(courses)
        .where(eq(courses.id, parsedCourseId))
        .limit(1);
      courseMeta = found;
    }

    const sessId = courseMeta?.sessionId ?? Number(sessionId);
    const targetLevel = courseMeta?.academicLevel ?? academicLevel;
    const semNum = courseMeta?.semesterNumber ?? Number(semesterNumber);

    if (
      !isValidPositiveId(sessId) ||
      !ACADEMIC_LEVELS.includes(targetLevel as (typeof ACADEMIC_LEVELS)[number])
    ) {
      return res.status(400).json({
        error: 'Valid course selection is required to start CBT.',
      });
    }

    const accessibleLevels = getAccessibleLevelsForUser(user);
    if (!accessibleLevels.includes(targetLevel!)) {
      return res.status(403).json({
        error: 'You do not have permission to access this academic level.',
      });
    }

    if (user.role !== 'admin') {
      const hasAccess = await hasVerifiedCourseAccess({
        userId: user.id,
        sessionId: sessId,
        courseId: courseMeta?.id ?? null,
        academicLevel: targetLevel!,
        semesterNumber: semNum,
      });

      if (!hasAccess) {
        return res.status(403).json({
          error: 'Please pay for this course before accessing this assessment.',
        });
      }
    }

    const [exam] = await db
      .select()
      .from(cbtExams)
      .where(
        courseMeta
          ? eq(cbtExams.courseId, courseMeta.id)
          : and(
              eq(cbtExams.sessionId, sessId),
              eq(cbtExams.academicLevel, targetLevel!),
              eq(cbtExams.semesterNumber, semNum)
            )
      )
      .limit(1);

    if (!exam || !exam.isPublished) {
      return res.status(404).json({
        error: 'The CBT exam for this course has not been published yet.',
      });
    }

    let questions = await db
      .select()
      .from(cbtQuestions)
      .where(eq(cbtQuestions.examId, exam.id))
      .orderBy(asc(cbtQuestions.questionNumber), asc(cbtQuestions.id));

    if (questions.length === 0) {
      return res.status(404).json({
        error: 'No questions have been uploaded for this CBT exam yet.',
      });
    }

    const priorAttempts = await db
      .select()
      .from(cbtAttempts)
      .where(and(eq(cbtAttempts.examId, exam.id), eq(cbtAttempts.userId, user.id)))
      .orderBy(desc(cbtAttempts.id));

    let attempt = priorAttempts[0];

    if (attempt && attempt.status === 'in_progress') {
      if (attempt.expiresAt.getTime() <= Date.now()) {
        attempt = await finalizeAttemptOnServer(attempt, exam);
      } else if (isRetake) {
        attempt = await finalizeAttemptOnServer(attempt, exam);
      }
    }

    if (attempt && attempt.status === 'submitted' && !isRetake) {
      return res.json({
        alreadySubmitted: true,
        attemptId: attempt.id,
      });
    }

    if (!attempt || isRetake) {
      const shuffledIds = await prepareCbtAttemptQuestionIds({
        exam,
        userId: user.id,
        allQuestions: questions,
        priorAttempts,
        targetCount: DEFAULT_CBT_QUESTIONS_PER_ATTEMPT,
        isRetake,
      });

      const startedAt = new Date();
      const expiresAt = new Date(
        startedAt.getTime() + Math.max(1, exam.durationMinutes) * 60_000
      );

      const [created] = await db
        .insert(cbtAttempts)
        .values({
          examId: exam.id,
          userId: user.id,
          questionOrderJson: JSON.stringify(shuffledIds),
          answersJson: '{}',
          flaggedJson: '[]',
          status: 'in_progress',
          totalQuestions: shuffledIds.length,
          startedAt,
          expiresAt,
        })
        .returning();
      attempt = created;

      questions = await db
        .select()
        .from(cbtQuestions)
        .where(eq(cbtQuestions.examId, exam.id))
        .orderBy(asc(cbtQuestions.questionNumber), asc(cbtQuestions.id));
    }

    const orderIds = safeParseNumberArray(attempt.questionOrderJson);
    const qMap = new Map(questions.map((q) => [q.id, q]));
    const orderedQuestions = orderIds
      .map((id) => qMap.get(id))
      .filter((q): q is typeof questions[number] => Boolean(q))
      .map((q, idx) => ({
        id: q.id,
        displayOrder: idx + 1,
        questionText: q.questionText,
        optionA: q.optionA,
        optionB: q.optionB,
        optionC: q.optionC,
        optionD: q.optionD,
        optionE: q.optionE,
      }));

    res.json({
      attempt: {
        id: attempt.id,
        examId: attempt.examId,
        status: attempt.status,
        startedAt: attempt.startedAt.toISOString(),
        expiresAt: attempt.expiresAt.toISOString(),
        submittedAt: null,
        totalQuestions: orderedQuestions.length,
        answers: safeParseJsonObject(attempt.answersJson),
        flagged: safeParseNumberArray(attempt.flaggedJson),
        score: null,
        percentage: null,
        passed: null,
      },
      exam: {
        id: exam.id,
        sessionId: exam.sessionId,
        courseId: exam.courseId,
        courseCode: courseMeta?.courseCode || null,
        courseTitle: courseMeta?.title || null,
        academicLevel: exam.academicLevel,
        semesterNumber: exam.semesterNumber,
        title: exam.title,
        instructions: exam.instructions,
        durationMinutes: exam.durationMinutes,
        passMarkPercent: exam.passMarkPercent,
      },
      questions: orderedQuestions,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Start CBT exam failed:', error);
    res.status(500).json({ error: 'Unable to start CBT exam.' });
  }
});

// Student: Autosave answer selection or flagged question state
app.patch('/api/student/cbt/attempt/:id/answer', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const attemptId = Number(req.params.id);
    if (!isValidPositiveId(attemptId)) {
      return res.status(400).json({ error: 'Invalid attempt ID.' });
    }

    const [attempt] = await db
      .select()
      .from(cbtAttempts)
      .where(and(eq(cbtAttempts.id, attemptId), eq(cbtAttempts.userId, user.id)))
      .limit(1);

    if (!attempt) {
      return res.status(404).json({ error: 'Exam attempt not found.' });
    }

    const [exam] = await db
      .select()
      .from(cbtExams)
      .where(eq(cbtExams.id, attempt.examId))
      .limit(1);
    if (!exam) {
      return res.status(404).json({ error: 'Exam not found.' });
    }

    if (attempt.status === 'submitted') {
      return res.status(409).json({
        error: 'This exam attempt has already been submitted.',
        alreadySubmitted: true,
        attemptId: attempt.id,
      });
    }

    if (attempt.expiresAt.getTime() < Date.now() - 5000) {
      await finalizeAttemptOnServer(attempt, exam);
      return res.status(409).json({
        error: 'Exam time has elapsed. Your answers have been automatically submitted.',
        expired: true,
        attemptId: attempt.id,
      });
    }

    const { questionId, selectedOption, flaggedQuestionIds } = req.body as {
      questionId?: number;
      selectedOption?: string | null;
      flaggedQuestionIds?: number[];
    };

    const validIds = new Set(safeParseNumberArray(attempt.questionOrderJson));
    const currentAnswers = safeParseJsonObject(attempt.answersJson);
    let currentFlagged = safeParseNumberArray(attempt.flaggedJson);

    if (questionId !== undefined) {
      const qIdNum = Number(questionId);
      if (!validIds.has(qIdNum)) {
        return res.status(400).json({ error: 'Question does not belong to this exam attempt.' });
      }
      if (selectedOption === null || selectedOption === '') {
        delete currentAnswers[String(qIdNum)];
      } else {
        const cleanLetter = String(selectedOption).toUpperCase() as CbtOptionLetter;
        if (!VALID_CBT_OPTIONS.has(cleanLetter)) {
          return res.status(400).json({ error: 'Invalid option selected.' });
        }
        currentAnswers[String(qIdNum)] = cleanLetter;
      }
    }

    if (Array.isArray(flaggedQuestionIds)) {
      currentFlagged = flaggedQuestionIds
        .map((id) => Number(id))
        .filter((id) => validIds.has(id));
    }

    await db
      .update(cbtAttempts)
      .set({
        answersJson: JSON.stringify(currentAnswers),
        flaggedJson: JSON.stringify(currentFlagged),
      })
      .where(eq(cbtAttempts.id, attempt.id));

    res.json({
      ok: true,
      answers: currentAnswers,
      flagged: currentFlagged,
    });
  } catch (error) {
    console.error('Save CBT answer failed:', error);
    res.status(500).json({ error: 'Unable to save exam answer.' });
  }
});

// Student: Submit CBT attempt and calculate score on server
app.post('/api/student/cbt/attempt/:id/submit', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const attemptId = Number(req.params.id);
    if (!isValidPositiveId(attemptId)) {
      return res.status(400).json({ error: 'Invalid attempt ID.' });
    }

    const [attempt] = await db
      .select()
      .from(cbtAttempts)
      .where(and(eq(cbtAttempts.id, attemptId), eq(cbtAttempts.userId, user.id)))
      .limit(1);

    if (!attempt) {
      return res.status(404).json({ error: 'Exam attempt not found.' });
    }

    const [exam] = await db
      .select()
      .from(cbtExams)
      .where(eq(cbtExams.id, attempt.examId))
      .limit(1);
    if (!exam) {
      return res.status(404).json({ error: 'Exam not found.' });
    }

    const { answers } = (req.body || {}) as {
      answers?: Record<string, CbtOptionLetter>;
    };

    const finalized = await finalizeAttemptOnServer(attempt, exam, answers);
    const orderIds = safeParseNumberArray(finalized.questionOrderJson);
    const finalAnswers = safeParseJsonObject(finalized.answersJson);

    const questionsRows = await db
      .select()
      .from(cbtQuestions)
      .where(eq(cbtQuestions.examId, exam.id));
    const qMap = new Map(questionsRows.map((q) => [q.id, q]));

    const review = orderIds
      .map((id) => qMap.get(id))
      .filter((q): q is typeof questionsRows[number] => Boolean(q))
      .map((q, idx) => {
        const selected = finalAnswers[String(q.id)] || null;
        return {
          id: q.id,
          displayOrder: idx + 1,
          questionText: q.questionText,
          optionA: q.optionA,
          optionB: q.optionB,
          optionC: q.optionC,
          optionD: q.optionD,
          optionE: q.optionE,
          selectedOption: selected,
          correctOption: q.correctOption as CbtOptionLetter,
          isCorrect: selected === q.correctOption,
        };
      });

    res.json({
      attempt: {
        id: finalized.id,
        examId: finalized.examId,
        status: finalized.status,
        score: finalized.score,
        totalQuestions: finalized.totalQuestions,
        percentage: finalized.percentage,
        passed: finalized.passed,
        startedAt: finalized.startedAt.toISOString(),
        expiresAt: finalized.expiresAt.toISOString(),
        submittedAt: finalized.submittedAt ? finalized.submittedAt.toISOString() : null,
      },
      exam: {
        id: exam.id,
        academicLevel: exam.academicLevel,
        semesterNumber: exam.semesterNumber,
        title: exam.title,
        durationMinutes: exam.durationMinutes,
        passMarkPercent: exam.passMarkPercent,
      },
      review,
    });
  } catch (error) {
    console.error('Submit CBT exam failed:', error);
    res.status(500).json({ error: 'Unable to submit CBT exam.' });
  }
});

// Student: View submitted CBT exam score & breakdown
app.get('/api/student/cbt/attempt/:id/result', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const attemptId = Number(req.params.id);
    if (!isValidPositiveId(attemptId)) {
      return res.status(400).json({ error: 'Invalid attempt ID.' });
    }

    const [attempt] = await db
      .select()
      .from(cbtAttempts)
      .where(eq(cbtAttempts.id, attemptId))
      .limit(1);

    if (!attempt) {
      return res.status(404).json({ error: 'Exam attempt not found.' });
    }
    if (attempt.userId !== user.id && user.role !== 'admin') {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const [exam] = await db
      .select()
      .from(cbtExams)
      .where(eq(cbtExams.id, attempt.examId))
      .limit(1);
    if (!exam) {
      return res.status(404).json({ error: 'Exam not found.' });
    }

    let finalAttempt = attempt;
    if (finalAttempt.status === 'in_progress') {
      if (finalAttempt.expiresAt.getTime() <= Date.now()) {
        finalAttempt = await finalizeAttemptOnServer(finalAttempt, exam);
      } else {
        return res.status(400).json({
          error: 'Exam attempt is still in progress. Submit your exam to view results.',
        });
      }
    }

    const orderIds = safeParseNumberArray(finalAttempt.questionOrderJson);
    const finalAnswers = safeParseJsonObject(finalAttempt.answersJson);

    const questionsRows = await db
      .select()
      .from(cbtQuestions)
      .where(eq(cbtQuestions.examId, exam.id));
    const qMap = new Map(questionsRows.map((q) => [q.id, q]));

    const review = orderIds
      .map((id) => qMap.get(id))
      .filter((q): q is typeof questionsRows[number] => Boolean(q))
      .map((q, idx) => {
        const selected = finalAnswers[String(q.id)] || null;
        return {
          id: q.id,
          displayOrder: idx + 1,
          questionText: q.questionText,
          optionA: q.optionA,
          optionB: q.optionB,
          optionC: q.optionC,
          optionD: q.optionD,
          optionE: q.optionE,
          selectedOption: selected,
          correctOption: q.correctOption as CbtOptionLetter,
          isCorrect: selected === q.correctOption,
        };
      });

    res.json({
      attempt: {
        id: finalAttempt.id,
        examId: finalAttempt.examId,
        status: finalAttempt.status,
        score: finalAttempt.score,
        totalQuestions: finalAttempt.totalQuestions,
        percentage: finalAttempt.percentage,
        passed: finalAttempt.passed,
        startedAt: finalAttempt.startedAt.toISOString(),
        expiresAt: finalAttempt.expiresAt.toISOString(),
        submittedAt: finalAttempt.submittedAt
          ? finalAttempt.submittedAt.toISOString()
          : null,
      },
      exam: {
        id: exam.id,
        academicLevel: exam.academicLevel,
        semesterNumber: exam.semesterNumber,
        title: exam.title,
        durationMinutes: exam.durationMinutes,
        passMarkPercent: exam.passMarkPercent,
      },
      review,
    });
  } catch (error) {
    console.error('Load CBT result failed:', error);
    res.status(500).json({ error: 'Unable to load CBT exam result.' });
  }
});

// ==================== ADMIN CBT EXAM MANAGEMENT ====================

app.get('/api/admin/cbt', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureInitialAcademicSeed();
    const sessions = await db
      .select()
      .from(academicSessions)
      .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id));
    const current = sessions.find((s) => s.isCurrent) || sessions[0];
    const sessionId = Number(req.query.sessionId) || current?.id;
    const academicLevel =
      typeof req.query.academicLevel === 'string' &&
      ACADEMIC_LEVELS.includes(req.query.academicLevel as (typeof ACADEMIC_LEVELS)[number])
        ? req.query.academicLevel
        : '100 Level';
    const requestedCourseId = Number(req.query.courseId);

    if (!sessionId) {
      return res.json({ exam: null, questions: [], attempts: [], slots: [], courses: [] });
    }

    await ensureCoursesForSession(sessionId, current?.id);

    const sessionCourses = await db
      .select()
      .from(courses)
      .where(eq(courses.sessionId, sessionId))
      .orderBy(asc(courses.academicLevel), asc(courses.sortOrder), asc(courses.id));

    const levelCourses = sessionCourses.filter((c) => c.academicLevel === academicLevel);
    const activeCourse =
      (isValidPositiveId(requestedCourseId)
        ? sessionCourses.find((c) => c.id === requestedCourseId)
        : undefined) ||
      levelCourses[0] ||
      sessionCourses[0];

    const effectiveLevel = activeCourse?.academicLevel || academicLevel;
    const effectiveSem = activeCourse?.semesterNumber || 1;

    const sessionExams = await db
      .select()
      .from(cbtExams)
      .where(eq(cbtExams.sessionId, sessionId));

    const allSessionExamIds = sessionExams.map((e) => e.id);
    const allQuestionsCounts =
      allSessionExamIds.length > 0
        ? await db
            .select({ id: cbtQuestions.id, examId: cbtQuestions.examId })
            .from(cbtQuestions)
            .where(inArray(cbtQuestions.examId, allSessionExamIds))
        : [];
    const allSessionAttempts =
      allSessionExamIds.length > 0
        ? await db
            .select({ id: cbtAttempts.id, examId: cbtAttempts.examId })
            .from(cbtAttempts)
            .where(inArray(cbtAttempts.examId, allSessionExamIds))
        : [];

    const slots = sessionCourses.map((course) => {
      const match = sessionExams.find((e) => e.courseId === course.id);
      return {
        courseId: course.id,
        courseCode: course.courseCode,
        courseTitle: course.title,
        academicLevel: course.academicLevel,
        semesterNumber: course.semesterNumber,
        examId: match?.id ?? null,
        title: match?.title ?? null,
        questionCount: match
          ? allQuestionsCounts.filter((q) => q.examId === match.id).length
          : 0,
        isPublished: match?.isPublished ?? false,
        attemptCount: match
          ? allSessionAttempts.filter((a) => a.examId === match.id).length
          : 0,
      };
    });

    const slotLectures = activeCourse
      ? await db
          .select({
            id: lectures.id,
            courseCode: lectures.courseCode,
            topicTitle: lectures.topicTitle,
            audioFileName: lectures.audioFileName,
            transcriptText: lectures.transcriptText,
          })
          .from(lectures)
          .where(eq(lectures.courseId, activeCourse.id))
          .orderBy(asc(lectures.topicOrder), asc(lectures.id))
      : [];

    const candidateBooks = await db
      .select({
        id: textbookImages.id,
        courseId: textbookImages.courseId,
        courseCode: textbookImages.courseCode,
        bookTitle: textbookImages.bookTitle,
      })
      .from(textbookImages)
      .where(
        and(
          or(
            eq(textbookImages.sessionId, sessionId),
            sql`${textbookImages.sessionId} IS NULL`
          ),
          or(
            eq(textbookImages.academicLevel, effectiveLevel),
            eq(textbookImages.academicLevel, 'All Levels')
          )
        )
      );

    const activeCodeNorm = activeCourse?.courseCode.trim().toLowerCase() || '';
    const slotTextbooks = activeCourse
      ? candidateBooks.filter(
          (tb) =>
            tb.courseId === activeCourse.id ||
            (activeCodeNorm && tb.courseCode.trim().toLowerCase() === activeCodeNorm) ||
            (tb.courseId === null && tb.courseCode.trim().toUpperCase() === 'GES')
        )
      : [];

    const mappedSlotLectures = slotLectures.map((l) => ({
      id: l.id,
      courseCode: l.courseCode,
      topicTitle: l.topicTitle,
      hasRealAudio: Boolean(l.audioFileName) && !l.audioFileName!.startsWith('seed_'),
      transcribed: Boolean(l.transcriptText?.trim()),
    }));

    const sourceReadiness = {
      uploadedAudioCount: mappedSlotLectures.filter((l) => l.hasRealAudio).length,
      transcribedAudioCount: mappedSlotLectures.filter(
        (l) => l.hasRealAudio && l.transcribed
      ).length,
      totalLectureCount: mappedSlotLectures.length,
      matchingTextbookCount: slotTextbooks.length,
      matchingBookTitles: Array.from(new Set(slotTextbooks.map((t) => t.bookTitle))),
      lectures: mappedSlotLectures,
    };

    const selectedExam = activeCourse
      ? sessionExams.find((e) => e.courseId === activeCourse.id) || null
      : null;

    if (!selectedExam) {
      return res.json({
        exam: null,
        questions: [],
        attempts: [],
        slots,
        courses: sessionCourses,
        sourceReadiness,
      });
    }

    const questionsList = await db
      .select()
      .from(cbtQuestions)
      .where(eq(cbtQuestions.examId, selectedExam.id))
      .orderBy(asc(cbtQuestions.questionNumber), asc(cbtQuestions.id));

    const attemptRows = await db
      .select()
      .from(cbtAttempts)
      .where(eq(cbtAttempts.examId, selectedExam.id))
      .orderBy(desc(cbtAttempts.startedAt));

    const userIds = Array.from(new Set(attemptRows.map((a) => a.userId)));
    const studentUsers =
      userIds.length > 0
        ? await db.select().from(users).where(inArray(users.id, userIds))
        : [];
    const userMap = new Map(studentUsers.map((u) => [u.id, u]));

    res.json({
      exam: {
        ...selectedExam,
        courseCode: activeCourse?.courseCode || null,
        courseTitle: activeCourse?.title || null,
        updatedAt: selectedExam.updatedAt.toISOString(),
      },
      questions: questionsList,
      attempts: attemptRows.map((a) => ({
        id: a.id,
        userId: a.userId,
        studentName: userMap.get(a.userId)?.fullName || 'Student',
        studentEmail: userMap.get(a.userId)?.email || '',
        status: a.status,
        score: a.score,
        totalQuestions: a.totalQuestions,
        percentage: a.percentage,
        passed: a.passed,
        startedAt: a.startedAt.toISOString(),
        submittedAt: a.submittedAt ? a.submittedAt.toISOString() : null,
      })),
      slots,
      courses: sessionCourses,
      sourceReadiness,
    });
  } catch (error) {
    console.error('Admin CBT load failed:', error);
    res.status(500).json({ error: 'Unable to load CBT exam data.' });
  }
});

app.post('/api/admin/cbt/prepare-step', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const {
      sessionId,
      courseId,
      academicLevel,
      semesterNumber,
      attemptedAudioIds,
      attemptedTextbookIds,
    } = req.body as {
      sessionId?: number | string;
      courseId?: number | string;
      academicLevel?: string;
      semesterNumber?: number | string;
      attemptedAudioIds?: number[];
      attemptedTextbookIds?: number[];
    };

    const parsedCourseId = Number(courseId);
    let courseMeta: typeof courses.$inferSelect | undefined;
    if (isValidPositiveId(parsedCourseId)) {
      const [found] = await db
        .select()
        .from(courses)
        .where(eq(courses.id, parsedCourseId))
        .limit(1);
      courseMeta = found;
    }

    const sessId = courseMeta?.sessionId ?? Number(sessionId);
    const targetLevel = courseMeta?.academicLevel ?? academicLevel;
    const semNum = (courseMeta?.semesterNumber ?? (Number(semesterNumber) === 2 ? 2 : 1)) as 1 | 2;
    if (
      !isValidPositiveId(sessId) ||
      typeof targetLevel !== 'string' ||
      !ACADEMIC_LEVELS.includes(targetLevel as (typeof ACADEMIC_LEVELS)[number])
    ) {
      return res.status(400).json({
        error: 'Valid course selection is required.',
      });
    }

    const result = await prepareNextCbtSourcesStep({
      sessionId: sessId,
      courseId: courseMeta?.id,
      academicLevel: targetLevel,
      semesterNumber: semNum,
      attemptedAudioIds: Array.isArray(attemptedAudioIds)
        ? attemptedAudioIds.filter((n) => Number.isInteger(n) && n > 0)
        : [],
      attemptedTextbookIds: Array.isArray(attemptedTextbookIds)
        ? attemptedTextbookIds.filter((n) => Number.isInteger(n) && n > 0)
        : [],
    });

    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('CBT prepare step warning:', error);
    res.status(500).json({ error: 'Unable to prepare CBT lecture/textbook sources.' });
  }
});

app.post('/api/admin/cbt/generate', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const {
      sessionId,
      courseId,
      academicLevel,
      semesterNumber,
      title,
      durationMinutes,
      passMarkPercent,
      isPublished,
      questionCount,
      skipInlineSlowExtraction,
    } = req.body as Record<string, string | number | boolean | undefined>;

    const parsedCourseId = Number(courseId);
    let courseMeta: typeof courses.$inferSelect | undefined;
    if (isValidPositiveId(parsedCourseId)) {
      const [found] = await db
        .select()
        .from(courses)
        .where(eq(courses.id, parsedCourseId))
        .limit(1);
      courseMeta = found;
    }

    const sessId = courseMeta?.sessionId ?? Number(sessionId);
    const targetLevel = courseMeta?.academicLevel ?? academicLevel;
    const semNum = (courseMeta?.semesterNumber ?? (Number(semesterNumber) === 2 ? 2 : 1)) as 1 | 2;

    if (
      !isValidPositiveId(sessId) ||
      typeof targetLevel !== 'string' ||
      !ACADEMIC_LEVELS.includes(targetLevel as (typeof ACADEMIC_LEVELS)[number])
    ) {
      return res.status(400).json({
        error: 'Valid course selection is required.',
      });
    }

    if (!isGeminiConfigured()) {
      return res.status(503).json({
        error: 'AI service is not configured yet.',
      });
    }

    const summary = await generateCbtExamFromAudioAndTextbooks({
      sessionId: sessId,
      courseId: courseMeta?.id,
      courseCode: courseMeta?.courseCode,
      courseTitle: courseMeta?.title,
      academicLevel: targetLevel,
      semesterNumber: semNum,
      title: typeof title === 'string' ? title : undefined,
      durationMinutes: Number(durationMinutes) || 45,
      passMarkPercent: Number(passMarkPercent) || 50,
      isPublished: isPublished !== false && isPublished !== 'false',
      questionCount: Number(questionCount) || DEFAULT_CBT_QUESTIONS_PER_ATTEMPT,
      skipInlineSlowExtraction: Boolean(skipInlineSlowExtraction),
    });

    res.json({ ok: true, summary });
  } catch (error) {
    console.error('AI CBT exam generation failed:', error);
    const status = (error as { status?: number })?.status;
    if (status === 429) {
      return res.status(429).json({
        error: 'AI service is busy right now. Please wait a moment and try again.',
      });
    }
    if (status === 503) {
      return res.status(503).json({
        error: 'The AI service is experiencing temporary high demand. Please try again in a few seconds.',
      });
    }
    const msg =
      error instanceof Error &&
      (/No uploaded audio/i.test(error.message) ||
        /AI did not return/i.test(error.message) ||
        /incomplete/i.test(error.message))
        ? error.message
        : 'Unable to generate CBT exam from audio lectures and textbooks right now.';
    const httpCode =
      error instanceof Error && /No uploaded audio/i.test(error.message)
        ? 400
        : 500;
    res.status(httpCode).json({ error: msg });
  }
});

app.post(
  '/api/admin/cbt/upload',
  requireAuth,
  requireAdmin,
  pdfUpload.fields([
    { name: 'questionsPdf', maxCount: 1 },
    { name: 'answersPdf', maxCount: 1 },
  ]),
  async (req: AuthRequest, res: Response) => {
    const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
    const qFile = files.questionsPdf?.[0];
    const aFile = files.answersPdf?.[0];

    try {
      const {
        sessionId,
        courseId: rawCourseId,
        academicLevel,
        semesterNumber,
        title,
        instructions,
        durationMinutes,
        passMarkPercent,
        isPublished,
        uploadedQuestionsFileName,
        uploadedAnswersFileName,
      } = req.body as Record<string, string>;

      const parsedCourseId = Number(rawCourseId);
      let courseMeta: typeof courses.$inferSelect | undefined;
      if (isValidPositiveId(parsedCourseId)) {
        const [found] = await db
          .select()
          .from(courses)
          .where(eq(courses.id, parsedCourseId))
          .limit(1);
        courseMeta = found;
      }

      const sessId = courseMeta?.sessionId ?? Number(sessionId);
      const targetLevel = courseMeta?.academicLevel ?? academicLevel;
      const semNum = courseMeta?.semesterNumber ?? (Number(semesterNumber) === 2 ? 2 : 1);

      if (
        !isValidPositiveId(sessId) ||
        !ACADEMIC_LEVELS.includes(targetLevel as (typeof ACADEMIC_LEVELS)[number])
      ) {
        return res.status(400).json({
          error: 'Valid course selection is required.',
        });
      }

      let qBuf: Buffer;
      let aBuf: Buffer | null = null;
      let qFileName: string;
      let aFileName: string | null = null;

      if (qFile?.buffer) {
        if (!validateUploadedPdfBuffer(qFile.buffer)) {
          return res.status(400).json({
            error: 'Uploaded file must be a valid PDF (.pdf) document.',
          });
        }
        qBuf = qFile.buffer;
        qFileName = buildUploadFileName('pdf', qFile.originalname, qFile.mimetype);
        await saveMediaBufferToDb(qFileName, 'application/pdf', qBuf);
      } else if (
        uploadedQuestionsFileName &&
        /^pdf_[a-f0-9-]+\.pdf$/i.test(uploadedQuestionsFileName.trim())
      ) {
        const cleanQName = path.basename(uploadedQuestionsFileName.trim());
        const loadedQ = await readMediaBufferFromDb(cleanQName);
        if (!loadedQ || !validateUploadedPdfBuffer(loadedQ.buffer)) {
          return res.status(400).json({
            error: 'Uploaded Questions & Answers PDF is invalid or missing. Please try again.',
          });
        }
        qBuf = loadedQ.buffer;
        qFileName = cleanQName;
      } else {
        return res.status(400).json({
          error: 'Please upload a PDF containing your CBT questions and answers.',
        });
      }

      if (aFile?.buffer) {
        if (!validateUploadedPdfBuffer(aFile.buffer)) {
          return res.status(400).json({
            error: 'Optional Answers file must be a valid PDF (.pdf) document.',
          });
        }
        aBuf = aFile.buffer;
        aFileName = buildUploadFileName('pdf', aFile.originalname, aFile.mimetype);
        await saveMediaBufferToDb(aFileName, 'application/pdf', aBuf);
      } else if (
        uploadedAnswersFileName &&
        /^pdf_[a-f0-9-]+\.pdf$/i.test(uploadedAnswersFileName.trim())
      ) {
        const cleanAName = path.basename(uploadedAnswersFileName.trim());
        const loadedA = await readMediaBufferFromDb(cleanAName);
        if (!loadedA || !validateUploadedPdfBuffer(loadedA.buffer)) {
          return res.status(400).json({
            error: 'Uploaded Answers PDF is invalid or missing. Please try again.',
          });
        }
        aBuf = loadedA.buffer;
        aFileName = cleanAName;
      }

      const parsed = await parseCbtExamPdfs(qBuf, aBuf);
      if (parsed.questions.length === 0) {
        return res.status(400).json({
          error:
            'Could not extract questions and matching answers from the uploaded PDF. Make sure questions are numbered (e.g., 1. Question...) with options A–D and include either an Answer line per question (e.g., Answer: B), a marked correct option (* or (Correct)), or an Answer Key section at the end of the PDF.',
        });
      }

      const safeTitle =
        title?.trim() ||
        (courseMeta
          ? `${courseMeta.courseCode} — ${courseMeta.title} CBT Examination`
          : `${targetLevel} ${semNum === 1 ? 'First' : 'Second'} Semester CBT Examination`);
      const safeDuration = Math.max(
        5,
        Math.min(240, Math.floor(Number(durationMinutes) || 30))
      );
      const safePassMark = Math.max(
        1,
        Math.min(100, Math.floor(Number(passMarkPercent) || 50))
      );
      const safeInstructions =
        instructions?.trim() ||
        'Read each question carefully. Select the best option. You can move between previous and next questions, flag questions for review, and submit before time runs out.';
      const publishFlag = isPublished !== 'false';

      let oldQuestionsFile: string | null = null;
      let oldAnswersFile: string | null = null;

      const saved = await db.transaction(async (tx) => {
        const [existingExam] = await tx
          .select()
          .from(cbtExams)
          .where(
            courseMeta
              ? eq(cbtExams.courseId, courseMeta.id)
              : and(
                  eq(cbtExams.sessionId, sessId),
                  eq(cbtExams.academicLevel, targetLevel!),
                  eq(cbtExams.semesterNumber, semNum)
                )
          )
          .limit(1);

        let examRow: typeof cbtExams.$inferSelect;
        if (existingExam) {
          oldQuestionsFile = existingExam.questionsFileName;
          oldAnswersFile = existingExam.answersFileName;

          const [updated] = await tx
            .update(cbtExams)
            .set({
              courseId: courseMeta?.id ?? existingExam.courseId,
              academicLevel: targetLevel!,
              semesterNumber: semNum,
              title: safeTitle,
              instructions: safeInstructions,
              durationMinutes: safeDuration,
              passMarkPercent: safePassMark,
              questionsFileName: qFileName,
              answersFileName: aFileName,
              isPublished: publishFlag,
              updatedAt: new Date(),
            })
            .where(eq(cbtExams.id, existingExam.id))
            .returning();
          examRow = updated;

          await tx
            .delete(cbtQuestions)
            .where(eq(cbtQuestions.examId, examRow.id));
          await tx
            .delete(cbtAttempts)
            .where(
              and(
                eq(cbtAttempts.examId, examRow.id),
                eq(cbtAttempts.status, 'in_progress')
              )
            );
        } else {
          const [created] = await tx
            .insert(cbtExams)
            .values({
              sessionId: sessId,
              courseId: courseMeta?.id ?? null,
              academicLevel: targetLevel!,
              semesterNumber: semNum,
              title: safeTitle,
              instructions: safeInstructions,
              durationMinutes: safeDuration,
              passMarkPercent: safePassMark,
              questionsFileName: qFileName,
              answersFileName: aFileName,
              isPublished: publishFlag,
            })
            .returning();
          examRow = created;
        }

        const insertedQuestions = await tx
          .insert(cbtQuestions)
          .values(
            parsed.questions.map((q, idx) => ({
              examId: examRow.id,
              questionNumber: q.questionNumber || idx + 1,
              questionText: q.questionText,
              optionA: q.optionA,
              optionB: q.optionB,
              optionC: q.optionC,
              optionD: q.optionD,
              optionE: q.optionE,
              correctOption: q.correctOption,
            }))
          )
          .returning();

        return { examRow, insertedQuestions };
      });

      if (oldQuestionsFile && oldQuestionsFile !== qFileName) {
        await deleteMediaFromDbAndDisk(oldQuestionsFile, 'pdf');
      }
      if (oldAnswersFile && oldAnswersFile !== aFileName) {
        await deleteMediaFromDbAndDisk(oldAnswersFile, 'pdf');
      }

      res.status(201).json({
        exam: saved.examRow,
        questions: saved.insertedQuestions,
        parsedSummary: {
          parsedCount: parsed.questions.length,
          rawQuestionCount: parsed.rawQuestionCount,
          rawAnswerCount: parsed.rawAnswerCount,
          unmatchedQuestionNumbers: parsed.unmatchedQuestionNumbers,
          parserUsed: parsed.parserUsed,
        },
      });
    } catch (error) {
      console.error('Admin CBT PDF upload failed:', error);
      res.status(500).json({ error: 'Unable to process uploaded CBT PDFs.' });
    }
  }
);

app.patch('/api/admin/cbt/:examId', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const examId = Number(req.params.examId);
    if (!isValidPositiveId(examId)) {
      return res.status(400).json({ error: 'Invalid CBT exam ID.' });
    }

    const { title, instructions, durationMinutes, passMarkPercent, isPublished } =
      req.body as {
        title?: string;
        instructions?: string;
        durationMinutes?: number;
        passMarkPercent?: number;
        isPublished?: boolean;
      };

    const updates: Partial<typeof cbtExams.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (title?.trim()) updates.title = title.trim();
    if (typeof instructions === 'string') updates.instructions = instructions.trim();
    if (durationMinutes !== undefined) {
      updates.durationMinutes = Math.max(
        5,
        Math.min(240, Math.floor(Number(durationMinutes) || 30))
      );
    }
    if (passMarkPercent !== undefined) {
      updates.passMarkPercent = Math.max(
        1,
        Math.min(100, Math.floor(Number(passMarkPercent) || 50))
      );
    }
    if (typeof isPublished === 'boolean') updates.isPublished = isPublished;

    const [updated] = await db
      .update(cbtExams)
      .set(updates)
      .where(eq(cbtExams.id, examId))
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'CBT exam not found.' });
    }
    res.json({ exam: updated });
  } catch (error) {
    console.error('Update CBT exam failed:', error);
    res.status(500).json({ error: 'Unable to update CBT exam settings.' });
  }
});

app.post('/api/admin/cbt/:examId/questions', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const examId = Number(req.params.examId);
    if (!isValidPositiveId(examId)) {
      return res.status(400).json({ error: 'Invalid CBT exam ID.' });
    }

    const {
      questionText,
      optionA,
      optionB,
      optionC,
      optionD,
      optionE,
      correctOption,
    } = req.body as Record<string, string>;

    const cleanCorrect = String(correctOption || '').trim().toUpperCase() as CbtOptionLetter;
    if (
      !questionText?.trim() ||
      !optionA?.trim() ||
      !optionB?.trim() ||
      !VALID_CBT_OPTIONS.has(cleanCorrect)
    ) {
      return res.status(400).json({
        error: 'Question text, options A and B, and a valid correct option (A–E) are required.',
      });
    }

    const existing = await db
      .select({ questionNumber: cbtQuestions.questionNumber })
      .from(cbtQuestions)
      .where(eq(cbtQuestions.examId, examId));
    const nextNum =
      existing.reduce((max, item) => Math.max(max, item.questionNumber), 0) + 1;

    const [created] = await db
      .insert(cbtQuestions)
      .values({
        examId,
        questionNumber: nextNum,
        questionText: questionText.trim(),
        optionA: optionA.trim(),
        optionB: optionB.trim(),
        optionC: (optionC || '').trim(),
        optionD: (optionD || '').trim(),
        optionE: optionE?.trim() || null,
        correctOption: cleanCorrect,
      })
      .returning();

    res.status(201).json({ question: created });
  } catch (error) {
    console.error('Add CBT question failed:', error);
    res.status(500).json({ error: 'Unable to add question.' });
  }
});

app.patch('/api/admin/cbt/questions/:questionId', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const questionId = Number(req.params.questionId);
    if (!isValidPositiveId(questionId)) {
      return res.status(400).json({ error: 'Invalid question ID.' });
    }

    const {
      questionText,
      optionA,
      optionB,
      optionC,
      optionD,
      optionE,
      correctOption,
    } = req.body as Record<string, string>;

    const updates: Partial<typeof cbtQuestions.$inferInsert> = {};
    if (questionText?.trim()) updates.questionText = questionText.trim();
    if (optionA?.trim()) updates.optionA = optionA.trim();
    if (optionB?.trim()) updates.optionB = optionB.trim();
    if (typeof optionC === 'string') updates.optionC = optionC.trim();
    if (typeof optionD === 'string') updates.optionD = optionD.trim();
    if (optionE !== undefined) updates.optionE = optionE?.trim() || null;
    if (correctOption) {
      const clean = correctOption.trim().toUpperCase() as CbtOptionLetter;
      if (!VALID_CBT_OPTIONS.has(clean)) {
        return res.status(400).json({ error: 'Correct option must be A, B, C, D, or E.' });
      }
      updates.correctOption = clean;
    }

    const [updated] = await db
      .update(cbtQuestions)
      .set(updates)
      .where(eq(cbtQuestions.id, questionId))
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'Question not found.' });
    }
    res.json({ question: updated });
  } catch (error) {
    console.error('Update CBT question failed:', error);
    res.status(500).json({ error: 'Unable to update question.' });
  }
});

app.delete('/api/admin/cbt/questions/:questionId', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const questionId = Number(req.params.questionId);
    if (!isValidPositiveId(questionId)) {
      return res.status(400).json({ error: 'Invalid question ID.' });
    }
    await db.delete(cbtQuestions).where(eq(cbtQuestions.id, questionId));
    res.json({ ok: true });
  } catch (error) {
    console.error('Delete CBT question failed:', error);
    res.status(500).json({ error: 'Unable to delete question.' });
  }
});

app.delete('/api/admin/cbt/attempts/:attemptId', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const attemptId = Number(req.params.attemptId);
    if (!isValidPositiveId(attemptId)) {
      return res.status(400).json({ error: 'Invalid attempt ID.' });
    }
    await db.delete(cbtAttempts).where(eq(cbtAttempts.id, attemptId));
    res.json({ ok: true });
  } catch (error) {
    console.error('Reset CBT attempt failed:', error);
    res.status(500).json({ error: 'Unable to reset student exam attempt.' });
  }
});

app.get('/api/admin/cbt/sample-pdfs/:kind', requireAuth, requireAdmin, (req: AuthRequest, res: Response) => {
  const kind =
    req.params.kind === 'answers'
      ? 'answers'
      : req.params.kind === 'combined'
        ? 'combined'
        : 'questions';
  const level =
    typeof req.query.level === 'string' &&
    ACADEMIC_LEVELS.includes(req.query.level as (typeof ACADEMIC_LEVELS)[number])
      ? req.query.level
      : '100 Level';
  const semLabel = Number(req.query.semester) === 2 ? 'Second Semester' : 'First Semester';

  const buf =
    kind === 'combined'
      ? buildSimplePdfFromLines(`${level} ${semLabel} - Sample Combined CBT PDF`, [
          '1. Which skill is central to effective university-level lecture listening?',
          'A. Passive daydreaming',
          'B. Active note-taking and identifying main ideas',
          'C. Memorizing punctuation only',
          'D. Skipping course outlines',
          'Answer: B',
          '2. Formal logical reasoning evaluates arguments based primarily on:',
          'A. Validity of structure and premises',
          'B. Volume of the speaker',
          'C. Popularity on social media',
          'D. Handwriting size',
          'Answer: A',
          '3. Proper scholarly citation in academic essays helps students avoid:',
          'A. Reading textbooks',
          'B. Plagiarism and uncredited borrowing',
          'C. Attending seminars',
          'D. Completing assignments',
          'Answer: B',
          '4. Civic ethics in a constitutional society emphasizes:',
          'A. Ignoring public laws',
          'B. Accountability, fairness, and responsible citizenship',
          'C. Avoiding community participation',
          'D. Eliminating public institutions',
          'Answer: B',
          '5. Reviewing lecture audio alongside summary PDFs before an exam promotes:',
          'A. Reduced comprehension',
          'B. Stronger conceptual retention and exam readiness',
          'C. Loss of study notes',
          'D. Shorter concentration span',
          'Answer: B',
        ])
      : kind === 'questions'
        ? buildSimplePdfFromLines(`${level} ${semLabel} - Sample CBT Questions`, [
            '1. Which skill is central to effective university-level lecture listening?',
            'A. Passive daydreaming',
            'B. Active note-taking and identifying main ideas',
            'C. Memorizing punctuation only',
            'D. Skipping course outlines',
            '2. Formal logical reasoning evaluates arguments based primarily on:',
            'A. Validity of structure and premises',
            'B. Volume of the speaker',
            'C. Popularity on social media',
            'D. Handwriting size',
            '3. Proper scholarly citation in academic essays helps students avoid:',
            'A. Reading textbooks',
            'B. Plagiarism and uncredited borrowing',
            'C. Attending seminars',
            'D. Completing assignments',
            '4. Civic ethics in a constitutional society emphasizes:',
            'A. Ignoring public laws',
            'B. Accountability, fairness, and responsible citizenship',
            'C. Avoiding community participation',
            'D. Eliminating public institutions',
            '5. Reviewing lecture audio alongside summary PDFs before an exam promotes:',
            'A. Reduced comprehension',
            'B. Stronger conceptual retention and exam readiness',
            'C. Loss of study notes',
            'D. Shorter concentration span',
          ])
        : buildSimplePdfFromLines(`${level} ${semLabel} - Sample CBT Answer Key`, [
            '1. B',
            '2. A',
            '3. B',
            '4. B',
            '5. B',
          ]);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="sample_cbt_${kind}_${level.replace(/\s+/g, '_')}.pdf"`
  );
  res.send(buf);
});

// ==================== AI TEXTBOOK IMAGES & STUDENT AI TUTOR ROUTES ====================

const textbookBgQueue: number[] = [];
const textbookBgQueuedIds = new Set<number>();
let textbookBgWorkerRunning = false;

function enqueueTextbookBackgroundIndex(ids: number[]) {
  if (!isGeminiConfigured()) return;
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) continue;
    if (textbookBgQueuedIds.has(id)) continue;
    if (textbookBgQueue.length >= 2000) break;
    textbookBgQueuedIds.add(id);
    textbookBgQueue.push(id);
  }
  if (!textbookBgWorkerRunning && textbookBgQueue.length > 0) {
    textbookBgWorkerRunning = true;
    setImmediate(() => {
      void runTextbookBackgroundWorker();
    });
  }
}

async function runTextbookBackgroundWorker() {
  try {
    while (textbookBgQueue.length > 0) {
      const id = textbookBgQueue.shift()!;
      textbookBgQueuedIds.delete(id);
      try {
        const [row] = await db
          .select()
          .from(textbookImages)
          .where(eq(textbookImages.id, id))
          .limit(1);
        if (!row || row.extractedText.trim().length > 0) continue;

        const loaded = await loadTextbookImageBytes(row.fileName, row.mimeType);
        if (!loaded) continue;

        const extractedText = await extractTextbookImageContent(
          loaded.buffer,
          loaded.mimeType,
          {
            bookTitle: row.bookTitle,
            courseCode: row.courseCode,
            pageLabel: row.pageLabel,
          }
        );
        if (extractedText.trim().length > 0) {
          await db
            .update(textbookImages)
            .set({ extractedText })
            .where(eq(textbookImages.id, id));
        }
      } catch (err) {
        console.warn(`Background textbook index skipped for page ${id}:`, err);
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
  } finally {
    textbookBgWorkerRunning = false;
  }
}

app.get('/api/admin/textbooks', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const academicLevel =
      typeof req.query.academicLevel === 'string' && req.query.academicLevel !== 'ALL'
        ? req.query.academicLevel
        : undefined;

    const rows = await db
      .select()
      .from(textbookImages)
      .where(academicLevel ? eq(textbookImages.academicLevel, academicLevel) : undefined)
      .orderBy(
        asc(textbookImages.bookTitle),
        asc(textbookImages.pageOrder),
        asc(textbookImages.id)
      );

    const existingDbSet = await listExistingDbMediaNames(rows.map((r) => r.fileName));

    res.json({
      textbooks: rows.map((r) => ({
        id: r.id,
        sessionId: r.sessionId,
        academicLevel: r.academicLevel,
        semesterNumber: r.semesterNumber,
        bookTitle: r.bookTitle,
        courseCode: r.courseCode,
        pageOrder: r.pageOrder,
        pageLabel: r.pageLabel,
        fileName: r.fileName,
        mimeType: r.mimeType,
        fileSizeBytes: r.fileSizeBytes,
        indexed: r.extractedText.trim().length > 0,
        extractedPreview: r.extractedText.trim().slice(0, 220),
        imageMissing:
          !existingDbSet.has(r.fileName) &&
          !fs.existsSync(resolveImagePath(r.fileName)),
        createdAt: r.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    console.error('List textbook images failed:', error);
    res.status(500).json({ error: 'Unable to load textbook images.' });
  }
});

app.post('/api/admin/textbooks', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const {
      sessionId,
      academicLevel,
      semesterNumber,
      bookTitle,
      courseCode,
      pageOrder,
      pageLabel,
      uploadedFileName,
    } = req.body as Record<string, string | number | undefined>;

    const cleanBookTitle = String(bookTitle || '').trim();
    if (!cleanBookTitle) {
      return res.status(400).json({ error: 'Textbook title is required.' });
    }

    const cleanFileName = path.basename(String(uploadedFileName || '').trim());
    if (!/^tb_[a-f0-9-]+\.[a-z0-9]{1,8}$/i.test(cleanFileName)) {
      return res.status(400).json({ error: 'Valid uploaded textbook image reference is required.' });
    }

    const cleanLevel =
      typeof academicLevel === 'string' &&
      (academicLevel === 'All Levels' ||
        ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number]))
        ? academicLevel
        : 'All Levels';

    const semNum = Number(semesterNumber);
    const cleanSem = semNum === 1 || semNum === 2 ? semNum : 0;
    const parsedSessId = Number(sessionId);
    const cleanSessionId = isValidPositiveId(parsedSessId) ? parsedSessId : null;
    const cleanCourse = String(courseCode || 'PAD').trim() || 'PAD';
    const orderNum = Math.max(1, Math.floor(Number(pageOrder) || 1));
    const cleanPageLabel = String(pageLabel || '').trim() || `Page ${orderNum}`;

    const meta = await getUploadedMediaMeta(cleanFileName);
    if (!meta || !meta.complete || meta.totalSizeBytes <= 0) {
      return res.status(400).json({
        error: 'Uploaded textbook image was not found in storage. Please upload again.',
      });
    }
    const header = await readMediaByteRangeFromDb(cleanFileName, 0, 4095);
    if (!header || !validateUploadedImageBuffer(header.slice, meta.mimeType, cleanFileName)) {
      await deleteMediaFromDbAndDisk(cleanFileName, 'image');
      return res.status(400).json({
        error: 'Selected file could not be stored as an image.',
      });
    }
    const resolvedMime = detectImageMimeFromBuffer(header.slice, meta.mimeType, cleanFileName);

    const [created] = await db
      .insert(textbookImages)
      .values({
        sessionId: cleanSessionId,
        academicLevel: cleanLevel,
        semesterNumber: cleanSem,
        bookTitle: cleanBookTitle,
        courseCode: cleanCourse,
        pageOrder: orderNum,
        pageLabel: cleanPageLabel,
        fileName: cleanFileName,
        mimeType: resolvedMime,
        fileSizeBytes: meta.totalSizeBytes,
        extractedText: '',
      })
      .returning();

    enqueueTextbookBackgroundIndex([created.id]);

    res.status(201).json({
      textbook: {
        id: created.id,
        sessionId: created.sessionId,
        academicLevel: created.academicLevel,
        semesterNumber: created.semesterNumber,
        bookTitle: created.bookTitle,
        courseCode: created.courseCode,
        pageOrder: created.pageOrder,
        pageLabel: created.pageLabel,
        fileName: created.fileName,
        mimeType: created.mimeType,
        fileSizeBytes: created.fileSizeBytes,
        indexed: false,
        extractedPreview: '',
        imageMissing: false,
        createdAt: created.createdAt.toISOString(),
      },
    });
  } catch (error) {
    console.error('Create textbook image failed:', error);
    res.status(500).json({ error: 'Unable to save textbook image.' });
  }
});

app.post('/api/admin/textbooks/batch', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const {
      sessionId,
      academicLevel,
      semesterNumber,
      bookTitle,
      courseCode,
      pages,
    } = req.body as {
      sessionId?: number | string;
      academicLevel?: string;
      semesterNumber?: number | string;
      bookTitle?: string;
      courseCode?: string;
      pages?: Array<{
        pageOrder?: number;
        pageLabel?: string;
        uploadedFileName?: string;
      }>;
    };

    const cleanBookTitle = String(bookTitle || '').trim();
    if (!cleanBookTitle) {
      return res.status(400).json({ error: 'Textbook title is required.' });
    }
    if (!Array.isArray(pages) || pages.length === 0) {
      return res.status(400).json({ error: 'Provide at least one uploaded textbook page.' });
    }
    if (pages.length > 250) {
      return res.status(400).json({
        error: 'Each registration batch supports up to 250 pages at once.',
      });
    }

    const cleanLevel =
      typeof academicLevel === 'string' &&
      (academicLevel === 'All Levels' ||
        ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number]))
        ? academicLevel
        : 'All Levels';

    const semNum = Number(semesterNumber);
    const cleanSem = semNum === 1 || semNum === 2 ? semNum : 0;
    const parsedSessId = Number(sessionId);
    const cleanSessionId = isValidPositiveId(parsedSessId) ? parsedSessId : null;
    const cleanCourse = String(courseCode || 'PAD').trim() || 'PAD';

    const validRows: Array<typeof textbookImages.$inferInsert> = [];
    let skippedCount = 0;

    for (let i = 0; i < pages.length; i += 10) {
      const slice = pages.slice(i, i + 10);
      const checked = await Promise.all(
        slice.map(async (entry, offset) => {
          const cleanFileName = path.basename(String(entry?.uploadedFileName || '').trim());
          if (!/^tb_[a-f0-9-]+\.[a-z0-9]{1,8}$/i.test(cleanFileName)) {
            return null;
          }
          const meta = await getUploadedMediaMeta(cleanFileName);
          if (!meta || !meta.complete || meta.totalSizeBytes <= 0) {
            return null;
          }
          const header = await readMediaByteRangeFromDb(cleanFileName, 0, 4095);
          if (!header || !validateUploadedImageBuffer(header.slice, meta.mimeType, cleanFileName)) {
            await deleteMediaFromDbAndDisk(cleanFileName, 'image');
            return null;
          }
          const resolvedMime = detectImageMimeFromBuffer(header.slice, meta.mimeType, cleanFileName);
          const orderNum = Math.max(1, Math.floor(Number(entry?.pageOrder) || i + offset + 1));
          const cleanPageLabel = String(entry?.pageLabel || '').trim() || `Page ${orderNum}`;
          return {
            sessionId: cleanSessionId,
            academicLevel: cleanLevel,
            semesterNumber: cleanSem,
            bookTitle: cleanBookTitle,
            courseCode: cleanCourse,
            pageOrder: orderNum,
            pageLabel: cleanPageLabel,
            fileName: cleanFileName,
            mimeType: resolvedMime,
            fileSizeBytes: meta.totalSizeBytes,
            extractedText: '',
          };
        })
      );

      for (const item of checked) {
        if (item) {
          validRows.push(item);
        } else {
          skippedCount += 1;
        }
      }
    }

    if (validRows.length === 0) {
      return res.status(400).json({
        error: 'None of the uploaded textbook pages had a valid image file in storage.',
      });
    }

    const created = await db.insert(textbookImages).values(validRows).returning();
    enqueueTextbookBackgroundIndex(created.map((c) => c.id));

    res.status(201).json({
      createdCount: created.length,
      skippedCount,
      textbooks: created.map((c) => ({
        id: c.id,
        sessionId: c.sessionId,
        academicLevel: c.academicLevel,
        semesterNumber: c.semesterNumber,
        bookTitle: c.bookTitle,
        courseCode: c.courseCode,
        pageOrder: c.pageOrder,
        pageLabel: c.pageLabel,
        fileName: c.fileName,
        mimeType: c.mimeType,
        fileSizeBytes: c.fileSizeBytes,
        indexed: false,
        extractedPreview: '',
        imageMissing: false,
        createdAt: c.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    console.error('Batch create textbook images failed:', error);
    res.status(500).json({ error: 'Unable to save textbook page batch.' });
  }
});

app.post(
  '/api/admin/textbooks/upload-bundle',
  requireAuth,
  requireAdmin,
  imageBundleUpload.array('images', 16),
  async (req: AuthRequest, res: Response) => {
    try {
      const files = (req.files as Express.Multer.File[] | undefined) || [];
      const {
        sessionId,
        academicLevel,
        semesterNumber,
        bookTitle,
        courseCode,
        pageOrders: rawPageOrders,
        pageLabels: rawPageLabels,
      } = req.body as Record<string, string | undefined>;

      const cleanBookTitle = String(bookTitle || '').trim();
      if (!cleanBookTitle) {
        return res.status(400).json({ error: 'Textbook title is required.' });
      }
      if (files.length === 0) {
        return res.status(400).json({ error: 'No textbook images were attached.' });
      }

      const cleanLevel =
        typeof academicLevel === 'string' &&
        (academicLevel === 'All Levels' ||
          ACADEMIC_LEVELS.includes(academicLevel as (typeof ACADEMIC_LEVELS)[number]))
          ? academicLevel
          : 'All Levels';

      const semNum = Number(semesterNumber);
      const cleanSem = semNum === 1 || semNum === 2 ? semNum : 0;
      const parsedSessId = Number(sessionId);
      const cleanSessionId = isValidPositiveId(parsedSessId) ? parsedSessId : null;
      const cleanCourse = String(courseCode || 'PAD').trim() || 'PAD';

      let parsedOrders: number[] = [];
      let parsedLabels: string[] = [];
      try {
        if (rawPageOrders) parsedOrders = JSON.parse(rawPageOrders) as number[];
      } catch {
        parsedOrders = [];
      }
      try {
        if (rawPageLabels) parsedLabels = JSON.parse(rawPageLabels) as string[];
      } catch {
        parsedLabels = [];
      }

      const chunkInserts: Array<typeof mediaChunks.$inferInsert> = [];
      const bookInserts: Array<typeof textbookImages.$inferInsert> = [];
      const rejectedFiles: string[] = [];

      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (
          !f?.buffer ||
          f.buffer.length === 0 ||
          !validateUploadedImageBuffer(f.buffer, f.mimetype, f.originalname)
        ) {
          rejectedFiles.push(f?.originalname || `Page ${i + 1}`);
          continue;
        }
        const safeFileName = buildUploadFileName('image', f.originalname, f.mimetype);
        const safeMime = detectImageMimeFromBuffer(
          f.buffer,
          f.mimetype,
          f.originalname
        );
        const orderNum = Math.max(1, Math.floor(Number(parsedOrders[i]) || i + 1));
        const cleanPageLabel = String(parsedLabels[i] || '').trim() || `Page ${orderNum}`;

        const totalSize = f.buffer.length;
        const totalChunks = Math.max(1, Math.ceil(totalSize / MEDIA_CHUNK_BYTES));
        for (let c = 0; c < totalChunks; c++) {
          const start = c * MEDIA_CHUNK_BYTES;
          const end = Math.min(totalSize, start + MEDIA_CHUNK_BYTES);
          chunkInserts.push({
            fileName: safeFileName,
            chunkIndex: c,
            totalChunks,
            mimeType: safeMime,
            totalSizeBytes: totalSize,
            dataBase64: f.buffer.subarray(start, end).toString('base64'),
          });
        }

        bookInserts.push({
          sessionId: cleanSessionId,
          academicLevel: cleanLevel,
          semesterNumber: cleanSem,
          bookTitle: cleanBookTitle,
          courseCode: cleanCourse,
          pageOrder: orderNum,
          pageLabel: cleanPageLabel,
          fileName: safeFileName,
          mimeType: safeMime,
          fileSizeBytes: totalSize,
          extractedText: '',
        });
      }

      if (bookInserts.length === 0) {
        return res.status(400).json({
          error: `Unable to upload (${rejectedFiles.slice(0, 3).join(', ')}): file was empty or blocked for safety.`,
        });
      }

      await db.insert(mediaChunks).values(chunkInserts);
      const created = await db.insert(textbookImages).values(bookInserts).returning();
      enqueueTextbookBackgroundIndex(created.map((c) => c.id));

      res.status(201).json({
        createdCount: created.length,
        skippedCount: rejectedFiles.length,
        rejectedFiles,
      });
    } catch (error) {
      console.error('Upload textbook image bundle failed:', error);
      res.status(500).json({ error: 'Unable to upload textbook image bundle.' });
    }
  }
);

app.post('/api/admin/textbooks/:id/reindex', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid textbook page ID.' });
    }
    const [existing] = await db
      .select()
      .from(textbookImages)
      .where(eq(textbookImages.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Textbook page not found.' });
    }
    if (!isGeminiConfigured()) {
      return res.status(503).json({
        error: 'AI service key is not configured yet in Settings > Secrets.',
      });
    }

    const loaded = await loadTextbookImageBytes(existing.fileName, existing.mimeType);
    if (!loaded) {
      return res.status(404).json({ error: 'Textbook image file is missing from storage.' });
    }

    const extractedText = await extractTextbookImageContent(
      loaded.buffer,
      loaded.mimeType,
      {
        bookTitle: existing.bookTitle,
        courseCode: existing.courseCode,
        pageLabel: existing.pageLabel,
      }
    );

    const [updated] = await db
      .update(textbookImages)
      .set({ extractedText })
      .where(eq(textbookImages.id, id))
      .returning();

    res.json({
      textbook: {
        id: updated.id,
        indexed: updated.extractedText.trim().length > 0,
        extractedPreview: updated.extractedText.trim().slice(0, 220),
      },
    });
  } catch (error) {
    console.error('Reindex textbook failed:', error);
    res.status(500).json({ error: 'Unable to index textbook image.' });
  }
});

app.delete('/api/admin/textbooks/book', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const bookTitle = typeof req.query.bookTitle === 'string' ? req.query.bookTitle.trim() : '';
    if (!bookTitle) {
      return res.status(400).json({ error: 'Book title is required.' });
    }
    const matching = await db
      .select()
      .from(textbookImages)
      .where(eq(textbookImages.bookTitle, bookTitle));

    if (matching.length > 0) {
      await db.delete(textbookImages).where(eq(textbookImages.bookTitle, bookTitle));
      for (const row of matching) {
        await deleteMediaFromDbAndDisk(row.fileName, 'image');
      }
    }
    res.json({ ok: true, deletedCount: matching.length });
  } catch (error) {
    console.error('Delete textbook book failed:', error);
    res.status(500).json({ error: 'Unable to remove textbook.' });
  }
});

app.delete('/api/admin/textbooks/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid textbook page ID.' });
    }
    const [existing] = await db
      .select()
      .from(textbookImages)
      .where(eq(textbookImages.id, id))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Textbook page not found.' });
    }
    await db.delete(textbookImages).where(eq(textbookImages.id, id));
    await deleteMediaFromDbAndDisk(existing.fileName, 'image');
    res.json({ ok: true });
  } catch (error) {
    console.error('Delete textbook page failed:', error);
    res.status(500).json({ error: 'Unable to delete textbook page.' });
  }
});

app.get('/api/ai/textbooks/:id/image', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!isValidPositiveId(id)) {
      return res.status(400).json({ error: 'Invalid textbook page ID.' });
    }
    const [row] = await db
      .select()
      .from(textbookImages)
      .where(eq(textbookImages.id, id))
      .limit(1);
    if (!row) {
      return res.status(404).json({ error: 'Textbook image not found.' });
    }
    const loaded = await loadTextbookImageBytes(row.fileName, row.mimeType);
    if (!loaded) {
      return res.status(404).json({ error: 'Textbook image missing from storage.' });
    }
    const contentType = loaded.mimeType || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (contentType.toLowerCase().includes('svg')) {
      res.setHeader('Content-Disposition', 'attachment; filename="textbook-page.svg"');
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(loaded.buffer);
  } catch (error) {
    console.error('Serve textbook image failed:', error);
    res.status(500).json({ error: 'Unable to load textbook image.' });
  }
});

app.get('/api/student/ai/context', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const accessibleLevels = getAccessibleLevelsForUser(user);
    const allTbRows = await db
      .select({
        bookTitle: textbookImages.bookTitle,
        courseCode: textbookImages.courseCode,
        academicLevel: textbookImages.academicLevel,
        semesterNumber: textbookImages.semesterNumber,
      })
      .from(textbookImages)
      .orderBy(asc(textbookImages.bookTitle));

    const rows =
      user.role === 'admin'
        ? allTbRows
        : allTbRows.filter(
            (r) =>
              r.academicLevel === 'All Levels' ||
              accessibleLevels.includes(r.academicLevel)
          );

    const grouped = new Map<
      string,
      {
        bookTitle: string;
        courseCode: string;
        academicLevel: string;
        semesterNumber: number;
        pageCount: number;
      }
    >();
    for (const r of rows) {
      const key = `${r.bookTitle}::${r.courseCode}::${r.academicLevel}`;
      const cur = grouped.get(key);
      if (cur) {
        cur.pageCount += 1;
      } else {
        grouped.set(key, {
          bookTitle: r.bookTitle,
          courseCode: r.courseCode,
          academicLevel: r.academicLevel,
          semesterNumber: r.semesterNumber,
          pageCount: 1,
        });
      }
    }

    const rawQuerySessionId = Number(req.query.sessionId);
    let effectiveSessionId =
      user.role === 'admin' && isValidPositiveId(rawQuerySessionId)
        ? rawQuerySessionId
        : user.currentSessionId;
    if (!effectiveSessionId) {
      const [activeSess] = await db
        .select({ id: academicSessions.id })
        .from(academicSessions)
        .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id))
        .limit(1);
      effectiveSessionId = activeSess?.id ?? null;
    }

    const lectureAudioRows = await db
      .select({
        sessionId: lectures.sessionId,
        academicLevel: lectures.academicLevel,
        audioFileName: lectures.audioFileName,
      })
      .from(lectures)
      .where(
        effectiveSessionId
          ? eq(lectures.sessionId, effectiveSessionId)
          : undefined
      );
    const levelFilteredAudioRows =
      user.role === 'admin'
        ? lectureAudioRows
        : lectureAudioRows.filter((l) => accessibleLevels.includes(l.academicLevel));
    const uploadedAudioCount = levelFilteredAudioRows.filter(
      (l) => Boolean(l.audioFileName) && !l.audioFileName!.startsWith('seed_')
    ).length;

    const messages = await getStudentChatHistory(user.id, 40);
    res.json({
      textbooks: Array.from(grouped.values()),
      totalPages: rows.length,
      uploadedAudioCount,
      messages,
    });
  } catch (error) {
    console.error('Load AI tutor context failed:', error);
    res.status(500).json({ error: 'Unable to load AI Tutor workspace.' });
  }
});

app.post('/api/student/ai/chat', aiChatRateLimiter, requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    const { message, scopeLevel, scopeSemester, scopeSessionId, scopeCourseId } = req.body as {
      message?: string;
      scopeLevel?: string;
      scopeSemester?: number;
      scopeSessionId?: number;
      scopeCourseId?: number;
    };

    const cleanMessage = String(message || '').trim();
    if (!cleanMessage) {
      return res.status(400).json({ error: 'Please enter a question to ask the AI Tutor.' });
    }
    if (cleanMessage.length > 4000) {
      return res.status(400).json({ error: 'Question cannot exceed 4,000 characters.' });
    }

    if (!isGeminiConfigured()) {
      return res.status(503).json({
        error: 'The AI Tutor is not configured yet. Please ask the administrator to add the AI key.',
      });
    }

    const recentHistory = await getStudentChatHistory(user.id, 12);
    const accessibleLevels = getAccessibleLevelsForUser(user);
    const resolvedLevel =
      user.role === 'admin' &&
      typeof scopeLevel === 'string' &&
      ACADEMIC_LEVELS.includes(scopeLevel as (typeof ACADEMIC_LEVELS)[number])
        ? scopeLevel
        : accessibleLevels[0];
    const resolvedSem =
      scopeSemester === 1 || scopeSemester === 2 ? scopeSemester : null;

    const parsedScopeSess = Number(scopeSessionId);
    let resolvedSessionId =
      user.role === 'admin' && isValidPositiveId(parsedScopeSess)
        ? parsedScopeSess
        : user.currentSessionId;
    if (!resolvedSessionId) {
      const [activeSess] = await db
        .select({ id: academicSessions.id })
        .from(academicSessions)
        .orderBy(desc(academicSessions.isCurrent), desc(academicSessions.id))
        .limit(1);
      resolvedSessionId = activeSess?.id ?? null;
    }

    const parsedScopeCourse = Number(scopeCourseId);
    const resolvedCourseId = isValidPositiveId(parsedScopeCourse) ? parsedScopeCourse : null;

    const result = await generateAiTutorReply({
      userId: user.id,
      studentName: user.fullName,
      studentLevel: resolvedLevel,
      sessionId: resolvedSessionId,
      semesterNumber: resolvedSem,
      courseId: resolvedCourseId,
      message: cleanMessage,
      history: recentHistory.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    });

    const [savedUserMsg] = await db
      .insert(aiChatMessages)
      .values({
        userId: user.id,
        role: 'user',
        content: cleanMessage,
        scopeLevel: resolvedLevel,
        scopeSemester: resolvedSem,
        citationsJson: '[]',
        webSourcesJson: '[]',
        refused: false,
      })
      .returning();

    const [savedAssistantMsg] = await db
      .insert(aiChatMessages)
      .values({
        userId: user.id,
        role: 'assistant',
        content: result.replyText,
        scopeLevel: resolvedLevel,
        scopeSemester: resolvedSem,
        citationsJson: JSON.stringify(result.citations),
        webSourcesJson: JSON.stringify(result.webSources),
        refused: result.refused,
      })
      .returning();

    res.json({
      userMessage: {
        id: savedUserMsg.id,
        role: 'user',
        content: savedUserMsg.content,
        citations: [],
        webSources: [],
        refused: false,
        createdAt: savedUserMsg.createdAt.toISOString(),
      },
      assistantMessage: {
        id: savedAssistantMsg.id,
        role: 'assistant',
        content: savedAssistantMsg.content,
        citations: result.citations,
        webSources: result.webSources,
        refused: result.refused,
        createdAt: savedAssistantMsg.createdAt.toISOString(),
      },
    });
  } catch (error) {
    console.error('AI tutor chat error:', error);
    const status = (error as { status?: number })?.status;
    const msg = error instanceof Error ? error.message : String(error);
    if (status === 429) {
      return res.status(429).json({
        error: 'The AI Tutor is receiving too many requests right now. Please wait a few seconds and try again.',
      });
    }
    if (status === 503 || /UNAVAILABLE|high demand|overloaded/i.test(msg)) {
      return res.status(503).json({
        error: 'The AI service is temporarily experiencing high demand. Please tap Send again in a moment.',
      });
    }
    res.status(500).json({
      error: 'Unable to generate an AI response right now. Please try again shortly.',
    });
  }
});

app.delete('/api/student/ai/history', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.dbUser!;
    await db.delete(aiChatMessages).where(eq(aiChatMessages.userId, user.id));
    res.json({ ok: true });
  } catch (error) {
    console.error('Clear AI chat history failed:', error);
    res.status(500).json({ error: 'Unable to clear chat history.' });
  }
});

// Error handler for multer & API routes (never leak raw internal/DB error messages)
app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
  console.error('Server error:', err);
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Uploaded file exceeds the maximum size limit.' });
    }
    return res.status(400).json({ error: 'Invalid file upload request.' });
  }
  if (
    err.message === 'Only MP3, WAV, M4A, OGG, AAC, WebM, or FLAC audio files are allowed.' ||
    err.message === 'Only MP4, WebM, MOV, M4V, MKV, AVI, or OGV video files are allowed.' ||
    err.message === 'Only MP3, WAV, M4A, OGG, or AAC audio files are allowed.' ||
    err.message === 'Only PDF files (.pdf) are allowed.'
  ) {
    return res.status(400).json({ error: err.message });
  }
  res.status(400).json({ error: 'Request could not be processed.' });
});

// Explicit JSON 404 for unknown /api/* routes (never fall through to index.html)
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
    const proto =
      rawProto === 'http' || rawProto === 'https'
        ? rawProto
        : 'https';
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

// Mount Vite middleware in dev or static files in production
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
      res.send(`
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
`.trim());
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
