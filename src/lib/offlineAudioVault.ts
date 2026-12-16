const DB_NAME = 'ges_audio_offline_vault';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

export interface VaultTrackRecord {
  lectureId: number;
  sessionId: number;
  courseId?: number | null;
  academicLevel: string;
  semesterNumber: number;
  topicOrder: number;
  courseCode: string;
  courseTitle?: string;
  topicTitle: string;
  description: string;
  durationSeconds: number;
  mimeType: string;
  sizeBytes: number;
  downloadedAt: string;
  blob: Blob;
}

export interface VaultTrackMeta {
  lectureId: number;
  sessionId: number;
  courseId?: number | null;
  academicLevel: string;
  semesterNumber: number;
  topicOrder: number;
  courseCode: string;
  courseTitle?: string;
  topicTitle: string;
  description: string;
  durationSeconds: number;
  mimeType: string;
  sizeBytes: number;
  downloadedAt: string;
}

function openVaultDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Offline storage is unavailable in this browser mode.'));
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'lectureId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open offline vault'));
    } catch (err) {
      reject(
        err instanceof Error ? err : new Error('Offline vault is unavailable.')
      );
    }
  });
}

export async function requestPersistentAppStorage(): Promise<boolean> {
  try {
    if (navigator.storage && navigator.storage.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // ignore unsupported environments
  }
  return false;
}

export async function saveLectureToVault(record: VaultTrackRecord): Promise<void> {
  await requestPersistentAppStorage();
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to save lecture in app vault'));
  });
}

export async function getLectureFromVault(
  lectureId: number
): Promise<VaultTrackRecord | null> {
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(lectureId);
    req.onsuccess = () => resolve((req.result as VaultTrackRecord) || null);
    req.onerror = () => reject(req.error || new Error('Failed to read from app vault'));
  });
}

export async function listVaultLectures(): Promise<VaultTrackMeta[]> {
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const rows = (req.result as VaultTrackRecord[]) || [];
      resolve(
        rows.map(({ blob: _blob, ...meta }) => ({
          ...meta,
        }))
      );
    };
    req.onerror = () => reject(req.error || new Error('Failed to list offline vault'));
  });
}

export async function removeLectureFromVault(lectureId: number): Promise<void> {
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(lectureId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to remove offline track'));
  });
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
