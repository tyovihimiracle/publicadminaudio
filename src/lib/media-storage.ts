import fs from 'fs';
import os from 'os';
import path from 'path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { mediaChunks } from '../db/schema.ts';

const BUNDLED_STORAGE_ROOT = path.resolve(process.cwd(), 'storage');
const STORAGE_ROOT = process.env.VERCEL
  ? path.join(os.tmpdir(), 'ges-storage')
  : BUNDLED_STORAGE_ROOT;

export const AUDIO_DIR = path.resolve(STORAGE_ROOT, 'audio');
export const VIDEO_DIR = path.resolve(STORAGE_ROOT, 'videos');
export const PDF_DIR = path.resolve(STORAGE_ROOT, 'pdfs');
export const IMAGE_DIR = path.resolve(STORAGE_ROOT, 'images');

/**
 * 1.5 MiB raw bytes per PostgreSQL chunk (~2 MiB base64), safely under
 * Vercel's 4.5 MB Serverless Function request & response payload ceiling.
 */
export const MEDIA_CHUNK_BYTES = 1_572_864;

export function ensureStorageDirs() {
  try {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
    fs.mkdirSync(VIDEO_DIR, { recursive: true });
    fs.mkdirSync(PDF_DIR, { recursive: true });
    fs.mkdirSync(IMAGE_DIR, { recursive: true });
  } catch {
    // Non-fatal on read-only environments
  }
}

export function resolveAudioPath(fileName: string): string {
  ensureStorageDirs();
  const safeName = path.basename(fileName);
  const resolved = path.resolve(AUDIO_DIR, safeName);
  if (!resolved.startsWith(AUDIO_DIR + path.sep)) {
    throw new Error('Invalid audio file path');
  }
  if (!fs.existsSync(resolved) && process.env.VERCEL) {
    const bundled = path.resolve(BUNDLED_STORAGE_ROOT, 'audio', safeName);
    if (
      bundled.startsWith(path.resolve(BUNDLED_STORAGE_ROOT, 'audio') + path.sep) &&
      fs.existsSync(bundled)
    ) {
      return bundled;
    }
  }
  return resolved;
}

export function resolveVideoPath(fileName: string): string {
  ensureStorageDirs();
  const safeName = path.basename(fileName);
  const resolved = path.resolve(VIDEO_DIR, safeName);
  if (!resolved.startsWith(VIDEO_DIR + path.sep)) {
    throw new Error('Invalid video file path');
  }
  if (!fs.existsSync(resolved) && process.env.VERCEL) {
    const bundled = path.resolve(BUNDLED_STORAGE_ROOT, 'videos', safeName);
    if (
      bundled.startsWith(path.resolve(BUNDLED_STORAGE_ROOT, 'videos') + path.sep) &&
      fs.existsSync(bundled)
    ) {
      return bundled;
    }
  }
  return resolved;
}

export function resolvePdfPath(fileName: string): string {
  ensureStorageDirs();
  const safeName = path.resolve(fileName) ? path.basename(fileName) : fileName;
  const resolved = path.resolve(PDF_DIR, safeName);
  if (!resolved.startsWith(PDF_DIR + path.sep)) {
    throw new Error('Invalid PDF file path');
  }
  if (!fs.existsSync(resolved) && process.env.VERCEL) {
    const bundled = path.resolve(BUNDLED_STORAGE_ROOT, 'pdfs', safeName);
    if (
      bundled.startsWith(path.resolve(BUNDLED_STORAGE_ROOT, 'pdfs') + path.sep) &&
      fs.existsSync(bundled)
    ) {
      return bundled;
    }
  }
  return resolved;
}

export function resolveImagePath(fileName: string): string {
  ensureStorageDirs();
  const safeName = path.basename(fileName);
  const resolved = path.resolve(IMAGE_DIR, safeName);
  if (!resolved.startsWith(IMAGE_DIR + path.sep)) {
    throw new Error('Invalid image file path');
  }
  if (!fs.existsSync(resolved) && process.env.VERCEL) {
    const bundled = path.resolve(BUNDLED_STORAGE_ROOT, 'images', safeName);
    if (
      bundled.startsWith(path.resolve(BUNDLED_STORAGE_ROOT, 'images') + path.sep) &&
      fs.existsSync(bundled)
    ) {
      return bundled;
    }
  }
  return resolved;
}

function readHeaderBytes(filePath: string, length: number): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

export function validateUploadedPdfBuffer(b: Buffer): boolean {
  if (!b || b.length < 5) return false;
  return b.subarray(0, 5).toString('ascii') === '%PDF-';
}

export function detectImageMimeFromBuffer(
  b: Buffer,
  fallbackMime?: string,
  originalName?: string
): string {
  if (b && b.length >= 8) {
    // PNG
    if (
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a
    ) {
      return 'image/png';
    }
    // JPEG (allow small leading NUL/metadata padding within first 128 bytes)
    const scanLimit = Math.min(b.length - 3, 128);
    for (let i = 0; i <= scanLimit; i++) {
      if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) {
        return 'image/jpeg';
      }
      if (b[i] !== 0x00 && i > 0) break;
    }
    // WebP
    if (
      b.length >= 12 &&
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    // GIF87a / GIF89a
    const gifSig = b.subarray(0, 6).toString('ascii');
    if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
      return 'image/gif';
    }
    // ISO BMFF containers: HEIC / HEIF / AVIF
    if (b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = b.subarray(8, 12).toString('ascii').toLowerCase();
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
      if (
        brand === 'heic' ||
        brand === 'heix' ||
        brand === 'hevc' ||
        brand === 'hevx' ||
        brand === 'mif1' ||
        brand === 'msf1'
      ) {
        return 'image/heic';
      }
    }
    // BMP
    if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    // TIFF / DNG
    if (
      (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||
      (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a)
    ) {
      return 'image/tiff';
    }
    // ICO / CUR
    if (
      b[0] === 0x00 &&
      b[1] === 0x00 &&
      (b[2] === 0x01 || b[2] === 0x02) &&
      b[3] === 0x00
    ) {
      return 'image/x-icon';
    }
    // SVG
    const headUtf8 = b.subarray(0, Math.min(b.length, 512)).toString('utf8').trimStart();
    if (/^(<\?xml[\s\S]*?)?<svg[\s>]/i.test(headUtf8)) {
      return 'image/svg+xml';
    }
    // JPEG 2000 / JPEG XL
    if (
      b.length >= 12 &&
      b[0] === 0x00 &&
      b[1] === 0x00 &&
      b[2] === 0x00 &&
      b[3] === 0x0c &&
      b.subarray(4, 8).toString('ascii') === 'jP  '
    ) {
      return 'image/jp2';
    }
    if (b[0] === 0xff && b[1] === 0x0a) return 'image/jxl';
  }

  if (fallbackMime && fallbackMime.startsWith('image/')) {
    return fallbackMime;
  }
  const lower = (originalName || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) return 'image/tiff';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

export function isGeminiSupportedImageMime(mimeType: string): boolean {
  const m = (mimeType || '').toLowerCase().split(';')[0].trim();
  return (
    m === 'image/jpeg' ||
    m === 'image/jpg' ||
    m === 'image/png' ||
    m === 'image/webp' ||
    m === 'image/gif' ||
    m === 'image/heic' ||
    m === 'image/heif'
  );
}

const IMAGE_EXT_REGEX =
  /\.(png|jpg|jpeg|jfif|pjpeg|pjp|webp|gif|heic|heif|avif|bmp|dib|tif|tiff|ico|svg|dng|jxl|jp2|apng)$/i;

export function validateUploadedImageBuffer(
  b: Buffer,
  mimeType?: string,
  originalName?: string
): boolean {
  if (!b || b.length < 4) return false;

  // Block dangerous executable or HTML/script payloads
  if (
    (b[0] === 0x4d && b[1] === 0x5a) || // PE/MZ executable
    (b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) || // ELF binary
    (b[0] === 0x23 && b[1] === 0x21) // #! script
  ) {
    return false;
  }
  const headText = b.subarray(0, Math.min(b.length, 256)).toString('utf8').trimStart();
  if (/^<!doctype\s+html|^<html\b|^<script\b/i.test(headText)) {
    return false;
  }

  // Known binary image magic bytes (including JPEG, PNG, WebP, GIF, HEIC, AVIF, BMP, TIFF, ICO, SVG, JP2, JXL)
  const detected = detectImageMimeFromBuffer(b, '', '');
  if (detected === 'image/svg+xml') {
    const svgCheck = b.subarray(0, Math.min(b.length, 65536)).toString('utf8');
    if (
      /<script\b|<foreignObject\b|\bon[a-z]+\s*=|javascript\s*:/i.test(svgCheck)
    ) {
      return false;
    }
    return true;
  }
  if (detected && detected !== 'image/jpeg') {
    return true;
  }
  const scanLimit = Math.min(b.length - 3, 128);
  for (let i = 0; i <= scanLimit; i++) {
    if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) {
      return true;
    }
    if (b[i] !== 0x00 && i > 0) break;
  }
  // Netpbm (P1..P6)
  if (/^P[1-6]\s/.test(headText)) {
    return true;
  }

  // Allow any non-executable file presented by browser/camera with an image/* MIME type or image extension
  if (mimeType && mimeType.toLowerCase().startsWith('image/')) {
    return true;
  }
  if (originalName && IMAGE_EXT_REGEX.test(originalName.trim())) {
    return true;
  }

  return false;
}

export function validateUploadedAudioBuffer(b: Buffer): boolean {
  if (!b || b.length < 4) return false;
  // WAV: RIFF....WAVE
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('ascii') === 'RIFF' &&
    b.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return true;
  }
  // FLAC
  if (b.subarray(0, 4).toString('ascii') === 'fLaC') return true;
  // AAC ADIF
  if (b.subarray(0, 4).toString('ascii') === 'ADIF') return true;
  // OGG
  if (b.subarray(0, 4).toString('ascii') === 'OggS') return true;
  // MP4 / M4A container (ftyp at offset 4)
  if (b.length >= 8 && b.subarray(4, 8).toString('ascii') === 'ftyp') {
    return true;
  }
  // WebM / Matroska EBML header
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    return true;
  }

  // Skip leading NUL padding (some encoders pad the start of MP3/AAC streams)
  let offset = 0;
  const maxZeroSkip = Math.min(b.length - 3, 4096);
  while (offset < maxZeroSkip && b[offset] === 0x00) {
    offset++;
  }

  // MP3 with ID3 tag
  if (
    offset + 3 <= b.length &&
    b.subarray(offset, offset + 3).toString('ascii') === 'ID3'
  ) {
    return true;
  }
  // Raw MPEG / ADTS AAC frame sync (0xFF followed by 0xE0 mask)
  if (
    offset + 2 <= b.length &&
    b[offset] === 0xff &&
    (b[offset + 1] & 0xe0) === 0xe0
  ) {
    return true;
  }
  return false;
}

export function validateUploadedVideoBuffer(
  b: Buffer,
  mimeType?: string,
  originalName?: string
): boolean {
  if (!b || b.length < 8) return false;
  // Block executable / HTML scripts
  if (
    (b[0] === 0x4d && b[1] === 0x5a) ||
    (b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) ||
    (b[0] === 0x23 && b[1] === 0x21)
  ) {
    return false;
  }
  // MP4 / MOV / M4V / 3GP ISO BMFF container (ftyp at offset 4, or moov/mdat/wide/free)
  const box4 = b.subarray(4, 8).toString('ascii');
  if (
    box4 === 'ftyp' ||
    box4 === 'moov' ||
    box4 === 'mdat' ||
    box4 === 'wide' ||
    box4 === 'free'
  ) {
    return true;
  }
  // WebM / Matroska EBML header
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    return true;
  }
  // AVI: RIFF....AVI
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('ascii') === 'RIFF' &&
    b.subarray(8, 11).toString('ascii') === 'AVI'
  ) {
    return true;
  }
  // OGG / OGV
  if (b.subarray(0, 4).toString('ascii') === 'OggS') {
    return true;
  }
  // FLV
  if (b.subarray(0, 3).toString('ascii') === 'FLV') {
    return true;
  }
  // MPEG-TS sync byte 0x47
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) {
    return true;
  }
  const hasVideoMime = Boolean(mimeType && mimeType.toLowerCase().startsWith('video/'));
  const hasVideoExt = Boolean(
    originalName && /\.(mp4|webm|mov|m4v|mkv|avi|ogv|3gp)$/i.test(originalName.trim())
  );
  return hasVideoMime || hasVideoExt;
}

export function validateUploadedPdfSignature(filePath: string): boolean {
  try {
    return validateUploadedPdfBuffer(readHeaderBytes(filePath, 8));
  } catch {
    return false;
  }
}

export function validateUploadedAudioSignature(filePath: string): boolean {
  try {
    return validateUploadedAudioBuffer(readHeaderBytes(filePath, 4096));
  } catch {
    return false;
  }
}

export function validateUploadedVideoSignature(
  filePath: string,
  mimeType?: string,
  originalName?: string
): boolean {
  try {
    return validateUploadedVideoBuffer(
      readHeaderBytes(filePath, 4096),
      mimeType,
      originalName
    );
  } catch {
    return false;
  }
}

export async function saveMediaBufferToDb(
  fileName: string,
  mimeType: string,
  buffer: Buffer
): Promise<void> {
  const safeName = path.basename(fileName);
  const totalSize = buffer.length;
  const totalChunks = Math.max(1, Math.ceil(totalSize / MEDIA_CHUNK_BYTES));

  await db.delete(mediaChunks).where(eq(mediaChunks.fileName, safeName));

  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * MEDIA_CHUNK_BYTES;
    const end = Math.min(totalSize, start + MEDIA_CHUNK_BYTES);
    const slice = buffer.subarray(start, end);
    await db.insert(mediaChunks).values({
      fileName: safeName,
      chunkIndex: idx,
      totalChunks,
      mimeType,
      totalSizeBytes: totalSize,
      dataBase64: slice.toString('base64'),
    });
  }
}

export async function saveMediaChunkToDb(params: {
  fileName: string;
  chunkIndex: number;
  totalChunks: number;
  mimeType: string;
  totalSizeBytes: number;
  buffer: Buffer;
}): Promise<void> {
  const safeName = path.basename(params.fileName);
  await db
    .insert(mediaChunks)
    .values({
      fileName: safeName,
      chunkIndex: params.chunkIndex,
      totalChunks: params.totalChunks,
      mimeType: params.mimeType,
      totalSizeBytes: params.totalSizeBytes,
      dataBase64: params.buffer.toString('base64'),
    })
    .onConflictDoUpdate({
      target: [mediaChunks.fileName, mediaChunks.chunkIndex],
      set: {
        totalChunks: params.totalChunks,
        mimeType: params.mimeType,
        totalSizeBytes: params.totalSizeBytes,
        dataBase64: params.buffer.toString('base64'),
      },
    });
}

export async function getUploadedMediaMeta(fileName: string): Promise<{
  exists: boolean;
  complete: boolean;
  totalChunks: number;
  totalSizeBytes: number;
  mimeType: string;
} | null> {
  const safeName = path.basename(fileName);
  const rows = await db
    .select({
      chunkIndex: mediaChunks.chunkIndex,
      totalChunks: mediaChunks.totalChunks,
      totalSizeBytes: mediaChunks.totalSizeBytes,
      mimeType: mediaChunks.mimeType,
    })
    .from(mediaChunks)
    .where(eq(mediaChunks.fileName, safeName))
    .orderBy(asc(mediaChunks.chunkIndex));

  if (rows.length === 0) return null;
  const expectedChunks = rows[0].totalChunks;
  const seen = new Set(rows.map((r) => r.chunkIndex));
  let complete = rows.length >= expectedChunks;
  if (complete) {
    for (let i = 0; i < expectedChunks; i++) {
      if (!seen.has(i)) {
        complete = false;
        break;
      }
    }
  }

  return {
    exists: true,
    complete,
    totalChunks: expectedChunks,
    totalSizeBytes: rows[0].totalSizeBytes,
    mimeType: rows[0].mimeType,
  };
}

export async function readMediaBufferFromDb(fileName: string): Promise<{
  buffer: Buffer;
  mimeType: string;
  totalSizeBytes: number;
} | null> {
  const safeName = path.basename(fileName);
  const rows = await db
    .select()
    .from(mediaChunks)
    .where(eq(mediaChunks.fileName, safeName))
    .orderBy(asc(mediaChunks.chunkIndex));

  if (rows.length === 0) return null;
  const parts = rows.map((r) => Buffer.from(r.dataBase64, 'base64'));
  const combined = Buffer.concat(parts);
  return {
    buffer: combined,
    mimeType: rows[0].mimeType,
    totalSizeBytes: rows[0].totalSizeBytes || combined.length,
  };
}

export async function readMediaByteRangeFromDb(
  fileName: string,
  start: number,
  end: number
): Promise<{
  slice: Buffer;
  totalSizeBytes: number;
  mimeType: string;
} | null> {
  const safeName = path.basename(fileName);
  const metaRows = await db
    .select({
      totalSizeBytes: mediaChunks.totalSizeBytes,
      mimeType: mediaChunks.mimeType,
      totalChunks: mediaChunks.totalChunks,
    })
    .from(mediaChunks)
    .where(and(eq(mediaChunks.fileName, safeName), eq(mediaChunks.chunkIndex, 0)))
    .limit(1);

  if (metaRows.length === 0) return null;
  const totalSizeBytes = metaRows[0].totalSizeBytes;
  const mimeType = metaRows[0].mimeType;
  if (totalSizeBytes <= 0 || start < 0 || start >= totalSizeBytes) {
    return null;
  }

  const clampedEnd = Math.min(end, totalSizeBytes - 1);
  const firstChunk = Math.floor(start / MEDIA_CHUNK_BYTES);
  const lastChunk = Math.floor(clampedEnd / MEDIA_CHUNK_BYTES);
  const neededIndices: number[] = [];
  for (let i = firstChunk; i <= lastChunk; i++) {
    neededIndices.push(i);
  }

  const chunkRows = await db
    .select()
    .from(mediaChunks)
    .where(
      and(
        eq(mediaChunks.fileName, safeName),
        inArray(mediaChunks.chunkIndex, neededIndices)
      )
    )
    .orderBy(asc(mediaChunks.chunkIndex));

  if (chunkRows.length === 0) return null;

  const slices: Buffer[] = [];
  for (const row of chunkRows) {
    const chunkBuf = Buffer.from(row.dataBase64, 'base64');
    const chunkStartGlobal = row.chunkIndex * MEDIA_CHUNK_BYTES;
    const chunkEndGlobal = chunkStartGlobal + chunkBuf.length - 1;
    const overlapStart = Math.max(start, chunkStartGlobal);
    const overlapEnd = Math.min(clampedEnd, chunkEndGlobal);
    if (overlapEnd >= overlapStart) {
      slices.push(
        chunkBuf.subarray(
          overlapStart - chunkStartGlobal,
          overlapEnd - chunkStartGlobal + 1
        )
      );
    }
  }

  return {
    slice: Buffer.concat(slices),
    totalSizeBytes,
    mimeType,
  };
}

export async function deleteMediaFromDbAndDisk(
  fileName: string | null | undefined,
  kind: 'audio' | 'video' | 'pdf' | 'image'
): Promise<void> {
  if (!fileName || fileName.startsWith('seed_')) return;
  const safeName = path.basename(fileName);
  try {
    await db.delete(mediaChunks).where(eq(mediaChunks.fileName, safeName));
  } catch {
    // ignore DB cleanup failure
  }
  try {
    const filePath =
      kind === 'audio'
        ? resolveAudioPath(safeName)
        : kind === 'video'
          ? resolveVideoPath(safeName)
          : kind === 'pdf'
            ? resolvePdfPath(safeName)
            : resolveImagePath(safeName);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore disk cleanup failure
  }
}

export async function listExistingDbMediaNames(
  fileNames: string[]
): Promise<Set<string>> {
  const unique = Array.from(
    new Set(fileNames.filter(Boolean).map((n) => path.basename(n)))
  );
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ fileName: mediaChunks.fileName })
    .from(mediaChunks)
    .where(and(inArray(mediaChunks.fileName, unique), eq(mediaChunks.chunkIndex, 0)));
  return new Set(rows.map((r) => r.fileName));
}

/**
 * Generates a valid PCM WAV audio file on disk (best-effort cache) or returns
 * the generated Buffer when disk is unavailable.
 */
export function buildSeedAudioBuffer(
  durationSeconds: number,
  baseFreqHz: number
): Buffer {
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const totalSamples = Math.max(1, Math.floor(sampleRate * durationSeconds));
  const dataSize = totalSamples * numChannels * (bitsPerSample / 8);
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buffer.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  const scaleIntervals = [1, 1.125, 1.25, 1.5, 1.333, 1.125];
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const phraseIndex = Math.floor(t / 2.5) % scaleIntervals.length;
    const localT = t % 2.5;
    const envelope =
      Math.min(1, localT / 0.12) * Math.exp(-localT * 0.85) * 0.45 + 0.12;
    const fadeInOut =
      Math.min(1, t / 0.3) * Math.min(1, Math.max(0, (durationSeconds - t) / 0.5));
    const f1 = baseFreqHz * scaleIntervals[phraseIndex];
    const f2 = f1 * 1.5;
    const sample =
      (Math.sin(2 * Math.PI * f1 * t) * 0.65 +
        Math.sin(2 * Math.PI * f2 * t) * 0.25 +
        Math.sin(2 * Math.PI * (f1 * 0.5) * t) * 0.2) *
      envelope *
      fadeInOut;
    const intSample = Math.max(-32767, Math.min(32767, Math.floor(sample * 11000)));
    buffer.writeInt16LE(intSample, 44 + i * 2);
  }

  return buffer;
}

export function ensureSeedAudioFile(
  fileName: string,
  durationSeconds: number,
  baseFreqHz: number
): number {
  const filePath = resolveAudioPath(fileName);
  if (fs.existsSync(filePath)) {
    return fs.statSync(filePath).size;
  }

  const buffer = buildSeedAudioBuffer(durationSeconds, baseFreqHz);
  try {
    fs.writeFileSync(filePath, buffer);
  } catch {
    // Non-fatal if cache directory isn't writable
  }
  return buffer.length;
}

function escapePdfText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

export function buildSeedPdfBuffer(
  title: string,
  subtitle: string,
  lines: string[]
): Buffer {
  const streamCommands: string[] = [
    'BT',
    '/F1 18 Tf',
    '54 740 Td',
    `(${escapePdfText(title)}) Tj`,
    '0 -22 Td',
    '/F1 11 Tf',
    `(${escapePdfText(subtitle)}) Tj`,
    '0 -28 Td',
    '/F1 10 Tf',
  ];

  for (const line of lines) {
    streamCommands.push(`(${escapePdfText(line)}) Tj`);
    streamCommands.push('0 -16 Td');
  }
  streamCommands.push('ET');
  const streamContent = streamCommands.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

export function ensureSeedPdfFile(
  fileName: string,
  title: string,
  subtitle: string,
  lines: string[]
): number {
  const filePath = resolvePdfPath(fileName);
  if (fs.existsSync(filePath)) {
    return fs.statSync(filePath).size;
  }

  const buf = buildSeedPdfBuffer(title, subtitle, lines);
  try {
    fs.writeFileSync(filePath, buf);
  } catch {
    // Non-fatal if cache directory isn't writable
  }
  return buf.length;
}
