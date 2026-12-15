import { auth } from './firebase';

let inMemoryToken: string | null = null;
let firebaseTokenProvider: (() => Promise<string | null>) | null = null;

const DOWNLOAD_SLICE_BYTES = 1_572_864; // 1.5 MiB slices stay well below Vercel's 4.5 MB limit
const UPLOAD_CHUNK_BYTES = 393_216; // 384 KiB chunks stay safely under 1 MB reverse-proxy & mobile ceilings

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setFirebaseTokenProvider(
  fn: (() => Promise<string | null>) | null
) {
  firebaseTokenProvider = fn;
}

async function resolveBearerToken(): Promise<string | null> {
  if (inMemoryToken) return inMemoryToken;
  if (firebaseTokenProvider) {
    return await firebaseTokenProvider();
  }
  if (auth.currentUser) {
    return await auth.currentUser.getIdToken();
  }
  return null;
}

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url) || !API_BASE) return url;
  return `${API_BASE}${url.startsWith('/') ? url : `/${url}`}`;
}

export class ApiError extends Error {
  status: number;
  data?: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export interface ApiFetchOptions extends RequestInit {
  retryOnTransient?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
  buildBody?: () => BodyInit;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function apiFetch<T = unknown>(
  url: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const { retryOnTransient, maxRetries, timeoutMs, buildBody, ...fetchInit } = options;
  const method = (fetchInit.method || 'GET').toUpperCase();
  const shouldRetry =
    retryOnTransient !== undefined ? retryOnTransient : method === 'GET';
  const retryLimit = shouldRetry ? (maxRetries ?? 2) : 0;

  let attempt = 0;
  while (true) {
    const token = await resolveBearerToken();
    const requestBody = buildBody ? buildBody() : fetchInit.body;
    const headers = new Headers(fetchInit.headers || {});
    headers.set('X-Requested-With', 'GES-Audio-Client');
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    try {
      if (typeof window !== 'undefined' && window.self !== window.top) {
        headers.set('X-Embedded-Frame', '1');
      }
    } catch {
      headers.set('X-Embedded-Frame', '1');
    }
    if (
      requestBody &&
      !(requestBody instanceof FormData) &&
      !headers.has('Content-Type')
    ) {
      headers.set('Content-Type', 'application/json');
    }

    const controller =
      typeof AbortController !== 'undefined' && timeoutMs && !fetchInit.signal
        ? new AbortController()
        : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

    let res: Response;
    try {
      res = await fetch(resolveApiUrl(url), {
        ...fetchInit,
        body: requestBody,
        signal: fetchInit.signal ?? controller?.signal,
        credentials: 'include',
        headers,
      });
    } catch (networkErr) {
      if (timer) clearTimeout(timer);
      if (attempt < retryLimit) {
        attempt += 1;
        await sleep(550 * attempt);
        continue;
      }
      const rawMsg =
        networkErr instanceof Error ? networkErr.message : String(networkErr);
      const isAbort =
        networkErr instanceof Error && networkErr.name === 'AbortError';
      if (isAbort || /failed to fetch|networkerror|load failed|aborted/i.test(rawMsg)) {
        throw new Error(
          'Unable to reach the server (network interrupted or request timed out). Please check your connection and try again.'
        );
      }
      throw networkErr;
    } finally {
      if (timer) clearTimeout(timer);
    }

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : await res.text();

    if (!res.ok) {
      if (attempt < retryLimit && isRetryableStatus(res.status)) {
        attempt += 1;
        await sleep(650 * attempt);
        continue;
      }
      let errMsg = `Request failed (${res.status})`;
      if (typeof data === 'object' && data && 'error' in data) {
        errMsg = String((data as { error: unknown }).error);
      } else if (res.status === 404 && !contentType.includes('application/json')) {
        errMsg =
          'Backend API not found (404). Make sure this app is hosted with its Node.js server (npm start) rather than static-only hosting.';
      }
      throw new ApiError(errMsg, res.status, data);
    }

    return data as T;
  }
}

export async function uploadMediaInChunks(
  file: File,
  kind: 'audio' | 'video' | 'pdf' | 'image',
  onProgress?: (percent: number) => void
): Promise<{ fileName: string; sizeBytes: number; mimeType: string }> {
  const totalSizeBytes = file.size;
  if (totalSizeBytes <= 0) {
    throw new Error('Selected file is empty.');
  }
  const chunkSize = UPLOAD_CHUNK_BYTES;
  const totalChunks = Math.max(1, Math.ceil(totalSizeBytes / chunkSize));
  const mimeType =
    file.type ||
    (kind === 'pdf'
      ? 'application/pdf'
      : kind === 'image'
        ? 'image/jpeg'
        : kind === 'video'
          ? 'video/mp4'
          : 'audio/mpeg');

  let assignedFileName = '';
  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const start = chunkIndex * chunkSize;
    const end = Math.min(totalSizeBytes, start + chunkSize);
    const rawSlice = file.slice(start, end);
    // Buffer slice bytes in RAM so mobile photo-picker handles cannot drop mid-request
    const sliceBuffer = await rawSlice.arrayBuffer();
    const sliceBlob = new Blob([sliceBuffer], { type: mimeType });

    const res = await apiFetch<{
      ok: boolean;
      fileName: string;
      chunkIndex: number;
      totalChunks: number;
    }>('/api/admin/media/chunk', {
      method: 'POST',
      retryOnTransient: true,
      maxRetries: 4,
      timeoutMs: 45_000,
      buildBody: () => {
        const fd = new FormData();
        fd.append('kind', kind);
        fd.append('chunkIndex', String(chunkIndex));
        fd.append('totalChunks', String(totalChunks));
        fd.append('totalSizeBytes', String(totalSizeBytes));
        fd.append('originalName', file.name);
        fd.append('mimeType', mimeType);
        if (assignedFileName) {
          fd.append('fileName', assignedFileName);
        }
        fd.append('chunk', sliceBlob, file.name);
        return fd;
      },
    });

    assignedFileName = res.fileName;
    if (onProgress) {
      onProgress(Math.min(99, Math.round(((chunkIndex + 1) / totalChunks) * 100)));
    }
  }

  if (onProgress) onProgress(100);
  return {
    fileName: assignedFileName,
    sizeBytes: totalSizeBytes,
    mimeType,
  };
}

async function parseBlobError(res: Response): Promise<string> {
  let msg = `Download failed (${res.status})`;
  try {
    const json = await res.json();
    if (json?.error) msg = String(json.error);
  } catch {
    // ignore non-JSON error bodies
  }
  return msg;
}

export async function fetchProtectedBlob(
  url: string,
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const token = await resolveBearerToken();
  const resolvedUrl = resolveApiUrl(url);

  const buildHeaders = (rangeHeader?: string) => {
    const headers = new Headers();
    headers.set('X-Requested-With', 'GES-Audio-Client');
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (rangeHeader) {
      headers.set('Range', rangeHeader);
    }
    return headers;
  };

  // Request first byte range so large files download cleanly in <=1.5 MiB slices on Vercel
  const firstRes = await fetch(resolvedUrl, {
    credentials: 'include',
    headers: buildHeaders(`bytes=0-${DOWNLOAD_SLICE_BYTES - 1}`),
  });

  if (!firstRes.ok) {
    throw new Error(await parseBlobError(firstRes));
  }

  const mimeType =
    firstRes.headers.get('content-type') || 'application/octet-stream';

  // If the server returned 206 Partial Content, fetch any remaining byte ranges
  if (firstRes.status === 206) {
    const contentRange = firstRes.headers.get('content-range') || '';
    const match = contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
    const firstPart = new Uint8Array(await firstRes.arrayBuffer());

    if (!match) {
      if (onProgress) onProgress(100);
      return { blob: new Blob([firstPart], { type: mimeType }), mimeType };
    }

    const rangeEnd = Number(match[2]);
    const totalBytes = Number(match[3]);
    const parts: Uint8Array[] = [firstPart];
    let loaded = firstPart.byteLength;

    if (onProgress && totalBytes > 0) {
      onProgress(Math.min(99, Math.round((loaded / totalBytes) * 100)));
    }

    let nextOffset = rangeEnd + 1;
    while (nextOffset < totalBytes) {
      const sliceEnd = Math.min(
        totalBytes - 1,
        nextOffset + DOWNLOAD_SLICE_BYTES - 1
      );
      const nextRes = await fetch(resolvedUrl, {
        credentials: 'include',
        headers: buildHeaders(`bytes=${nextOffset}-${sliceEnd}`),
      });
      if (!nextRes.ok) {
        throw new Error(await parseBlobError(nextRes));
      }
      const nextBuf = new Uint8Array(await nextRes.arrayBuffer());
      if (nextBuf.byteLength === 0) break;
      parts.push(nextBuf);
      loaded += nextBuf.byteLength;
      nextOffset += nextBuf.byteLength;
      if (onProgress && totalBytes > 0) {
        onProgress(Math.min(99, Math.round((loaded / totalBytes) * 100)));
      }
    }

    const blob = new Blob(parts as BlobPart[], { type: mimeType });
    if (onProgress) onProgress(100);
    return { blob, mimeType };
  }

  // Otherwise server returned full 200 OK response
  const total = Number(firstRes.headers.get('content-length') || 0);
  if (!firstRes.body || !total || !onProgress) {
    const blob = await firstRes.blob();
    if (onProgress) onProgress(100);
    return { blob, mimeType };
  }

  const reader = firstRes.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(Math.min(99, Math.round((loaded / total) * 100)));
    }
  }

  const blob = new Blob(chunks as BlobPart[], { type: mimeType });
  onProgress(100);
  return { blob, mimeType };
}
