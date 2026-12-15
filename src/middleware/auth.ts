import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { academicSessions, users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(32).toString('hex'));

function getTokenSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const stableSeed =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.SQL_PASSWORD ||
    process.env.PGPASSWORD ||
    process.env.SQL_HOST ||
    process.env.POSTGRES_HOST ||
    process.env.PAYSTACK_SECRET_KEY;
  if (stableSeed) {
    return crypto
      .createHmac('sha256', 'ges-session-signing-v1')
      .update(stableSeed)
      .digest('hex');
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function computeTokenVersion(
  passwordHash?: string | null,
  tokenEpoch = 1
): string {
  return crypto
    .createHash('sha256')
    .update(`${passwordHash || 'no-password-hash'}:epoch=${tokenEpoch}`)
    .digest('hex')
    .slice(0, 16);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function verifyPasswordTimingSafe(
  password: string,
  storedHash?: string | null
): boolean {
  if (!storedHash) {
    verifyPassword(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return verifyPassword(password, storedHash);
}

export interface SessionTokenPayload {
  uid: string;
  email: string;
  tv: string;
  exp: number;
}

export function issueSessionToken(
  uid: string,
  email: string,
  passwordHash?: string | null,
  rememberMe = true,
  tokenEpoch = 1
): string {
  const ttlMs = rememberMe
    ? 1000 * 60 * 60 * 24 * 30
    : 1000 * 60 * 60 * 24 * 7;
  const payload: SessionTokenPayload = {
    uid,
    email,
    tv: computeTokenVersion(passwordHash, tokenEpoch),
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  return `ges.${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  if (!token.startsWith('ges.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as SessionTokenPayload;
    if (!parsed.uid || !parsed.email || !parsed.tv || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface MediaStreamTokenPayload {
  userId: number;
  lectureId: number;
  kind: 'audio' | 'video';
  exp: number;
}

export function issueMediaStreamToken(
  userId: number,
  lectureId: number,
  kind: 'audio' | 'video'
): string {
  const payload: MediaStreamTokenPayload = {
    userId,
    lectureId,
    kind,
    exp: Date.now() + 1000 * 60 * 60 * 4,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(`ms:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyMediaStreamToken(
  token: string
): MediaStreamTokenPayload | null {
  if (!token || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(`ms:${encoded}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as MediaStreamTokenPayload;
    if (
      !Number.isInteger(parsed.userId) ||
      !Number.isInteger(parsed.lectureId) ||
      (parsed.kind !== 'audio' && parsed.kind !== 'video') ||
      !parsed.exp ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isDesignatedAdminEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const envAdmin = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  return (
    normalized === 'tyovihidanielmiracle2006@gmail.com' ||
    normalized === 'dmlimited@gmail.com' ||
    (envAdmin.length > 0 && normalized === envAdmin)
  );
}

export const SESSION_COOKIE_NAME = 'ges_session';

function parseCookieHeader(header?: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) return map;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        map.set(key, decodeURIComponent(val));
      } catch {
        map.set(key, val);
      }
    }
  }
  return map;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (proto.includes('https')) return true;
  const origin = String(req.headers.origin || '').toLowerCase();
  return origin.startsWith('https://');
}

function isCrossSiteIframeRequest(req: Request): boolean {
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const embeddedHeader = String(req.headers['x-embedded-frame'] || '').trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  return (
    dest === 'iframe' ||
    site === 'cross-site' ||
    embeddedHeader === '1' ||
    host.startsWith('ais-dev-') ||
    host.startsWith('ais-pre-')
  );
}

export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  rememberMe = true
): void {
  const maxAgeSec = rememberMe ? 60 * 60 * 24 * 30 : 60 * 60 * 24 * 7;
  const secure = isSecureRequest(req);
  const crossSiteIframe = secure && isCrossSiteIframeRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
    crossSiteIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  if (crossSiteIframe) parts.push('Partitioned');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const crossSiteIframe = secure && isCrossSiteIframeRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    crossSiteIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  if (crossSiteIframe) parts.push('Partitioned');
  res.append('Set-Cookie', parts.join('; '));
}

export type DbUser = typeof users.$inferSelect;

export interface AuthRequest extends Request {
  dbUser?: DbUser;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  let token = '';
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    token = cookies.get(SESSION_COOKIE_NAME) || '';
  }

  if (!token || token.length > 4096) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid session' });
  }

  try {
    // 1. Check server-issued GES session token
    const sessionPayload = verifySessionToken(token);
    if (sessionPayload) {
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.uid, sessionPayload.uid))
        .limit(1);
      if (!user || user.email.toLowerCase() !== sessionPayload.email.toLowerCase()) {
        return res.status(401).json({ error: 'Unauthorized: Invalid session' });
      }
      const expectedTv = Buffer.from(
        computeTokenVersion(user.passwordHash, user.tokenEpoch ?? 1)
      );
      const actualTv = Buffer.from(sessionPayload.tv);
      if (
        expectedTv.length !== actualTv.length ||
        !crypto.timingSafeEqual(expectedTv, actualTv)
      ) {
        return res.status(401).json({ error: 'Unauthorized: Session has been revoked' });
      }
      req.dbUser = user;
      return next();
    }

    // 2. Verify Firebase ID Token
    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email || '').trim().toLowerCase();
    const emailVerified = decoded.email_verified === true;
    const [existing] = await db
      .select()
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    if (existing) {
      req.dbUser = existing;
      return next();
    }

    // Only link by email when Firebase confirms email_verified === true
    if (email && emailVerified) {
      const [byEmail] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (byEmail) {
        req.dbUser = byEmail;
        return next();
      }
    }

    return res.status(401).json({ error: 'Unauthorized: Account registration required' });
  } catch (error) {
    console.error('Authentication verification failed:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired session' });
  }
};

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  if (!req.dbUser || req.dbUser.role !== 'admin') {
    return res
      .status(403)
      .json({ error: 'Forbidden: Administrator access required' });
  }
  return next();
};
