import { type User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ACADEMIC_LEVELS,
  CURRENT_LEGAL_TERMS_VERSION,
  isBootstrapAdminEmail,
  SEED_COURSES_BY_LEVEL,
} from './defaultCatalog.ts';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import {
  getSeedLectureAudioBlob,
  getSeedPdfBlobForMaterial,
} from './seedMediaClient.ts';
import type {
  AcademicLevel,
  AcademicSession,
  AdminOverviewPayload,
  AiChatMessageItem,
  AiTextbookCitation,
  AiTutorContextPayload,
  AiWebSource,
  CourseBlock,
  CourseRow,
  LectureItem,
  LectureProgressInfo,
  NotificationItem,
  PaymentRecord,
  PdfMaterialItem,
  StudentDashboardPayload,
  TextbookImageItem,
  UserProfile,
} from '../types.ts';

const FIRESTORE_CHUNK_BYTES = 450_000;
const CHUNK_BATCH_OPS = 8;

let idCounter = 0;
export function generateNumericId(): number {
  idCounter = (idCounter + 1) % 100;
  return Math.floor(Date.now() / 10) * 100 + idCounter + 1;
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (
    val &&
    typeof val === 'object' &&
    'toDate' in val &&
    typeof (val as { toDate?: unknown }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

function toNullableIsoString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (
    val &&
    typeof val === 'object' &&
    'toDate' in val &&
    typeof (val as { toDate?: unknown }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return null;
}

function sanitizeChunkFileName(
  kind: 'audio' | 'video' | 'pdf' | 'image',
  originalName: string
): string {
  const cleanOriginal = (originalName || `${kind}_file`)
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .replace(/__+/g, '_')
    .replace(/^[._-]+/, '');
  const trimmed = cleanOriginal.slice(-90) || `${kind}_upload`;
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${kind}_${Date.now()}_${rand}_${trimmed}`.slice(0, 160);
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizeAcademicLevel(lvl: string | undefined | null): AcademicLevel {
  if (
    lvl === '100 Level' ||
    lvl === '200 Level' ||
    lvl === '300 Level' ||
    lvl === '400 Level' ||
    lvl === 'Graduated'
  ) {
    return lvl;
  }
  return '100 Level';
}

export function getAccessibleLevels(userLevel: string): string[] {
  if (userLevel === 'Graduated') {
    return ['100 Level', '200 Level', '300 Level', '400 Level'];
  }
  if (
    userLevel === '100 Level' ||
    userLevel === '200 Level' ||
    userLevel === '300 Level' ||
    userLevel === '400 Level'
  ) {
    return [userLevel];
  }
  return ['100 Level'];
}

export interface StudentRow extends UserProfile {
  purchasedCoursesCount: number;
  totalPaidNgn: number;
  completedLecturesCount: number;
}

interface RawUserDoc {
  id: number;
  uid: string;
  fullName: string;
  email: string;
  role: 'student' | 'admin';
  academicLevel: AcademicLevel;
  currentSessionId: number | null;
  needsOnboarding: boolean;
  termsAcceptedVersion: string | null;
  termsAcceptedAt: unknown;
  whatsappConfirmed: boolean;
  createdAt: unknown;
  updatedAt: unknown;
}

function mapUserDoc(data: RawUserDoc): UserProfile {
  return {
    id: Number(data.id),
    uid: String(data.uid),
    fullName: String(data.fullName || 'Student'),
    email: String(data.email || ''),
    role: data.role === 'admin' ? 'admin' : 'student',
    academicLevel: normalizeAcademicLevel(data.academicLevel),
    currentSessionId:
      typeof data.currentSessionId === 'number' ? data.currentSessionId : 1,
    needsOnboarding: Boolean(data.needsOnboarding),
    termsAcceptedVersion: data.termsAcceptedVersion || null,
    termsAcceptedAt: toNullableIsoString(data.termsAcceptedAt),
    createdAt: toIsoString(data.createdAt),
  };
}

// ==================== USER PROFILE & SEEDING ====================

const inFlightUserProfilePromises = new Map<string, Promise<UserProfile>>();

export async function getOrCreateUserProfile(
  fbUser: FirebaseUser,
  signupExtras?: {
    fullName?: string;
    academicLevel?: string;
    whatsappConfirmed?: boolean;
    acceptedLegalTerms?: boolean;
  }
): Promise<UserProfile> {
  const existingInFlight = inFlightUserProfilePromises.get(fbUser.uid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = (async () => {
    const userPath = `users/${fbUser.uid}`;
    let existingSnap;
    try {
      existingSnap = await getDoc(doc(db, 'users', fbUser.uid));
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, userPath);
    }

    if (existingSnap.exists()) {
      return mapUserDoc(existingSnap.data() as RawUserDoc);
    }

    // Ensure the Firebase Auth ID token carries the latest email_verified claim
    try {
      await fbUser.getIdToken(true);
    } catch {
      // proceed with active token if refresh fails transiently
    }

    let isInAdminsCollection = false;
    try {
      const adminDoc = await getDoc(doc(db, 'admins', fbUser.uid));
      isInAdminsCollection = adminDoc.exists();
    } catch {
      isInAdminsCollection = false;
    }

    const email = (fbUser.email || '').trim().toLowerCase();
    const isAdminUser = isInAdminsCollection || isBootstrapAdminEmail(email);

    let currentSessionId = 1;
    try {
      const sessSnap = await getDocs(
        query(
          collection(db, 'academic_sessions'),
          where('isCurrent', '==', true),
          limit(1)
        )
      );
      if (!sessSnap.empty) {
        currentSessionId = Number(sessSnap.docs[0].data().id) || 1;
      }
    } catch {
      currentSessionId = 1;
    }

    const numericId = generateNumericId();
    const fallbackName =
      signupExtras?.fullName?.trim() ||
      fbUser.displayName?.trim() ||
      (email ? email.split('@')[0] : 'Student');
    const chosenLevel = normalizeAcademicLevel(signupExtras?.academicLevel);
    const needsOnboarding =
      !isAdminUser && !signupExtras?.academicLevel && chosenLevel === '100 Level';
    const acceptedLegal = Boolean(signupExtras?.acceptedLegalTerms);

    const payload = {
      id: numericId,
      uid: fbUser.uid,
      fullName: fallbackName.slice(0, 160),
      email: email.slice(0, 254),
      role: isAdminUser ? ('admin' as const) : ('student' as const),
      academicLevel: isAdminUser ? ('400 Level' as const) : chosenLevel,
      currentSessionId,
      needsOnboarding: isAdminUser ? false : needsOnboarding,
      termsAcceptedVersion: acceptedLegal ? CURRENT_LEGAL_TERMS_VERSION : null,
      termsAcceptedAt: acceptedLegal ? serverTimestamp() : null,
      whatsappConfirmed: Boolean(signupExtras?.whatsappConfirmed || isAdminUser),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'users', fbUser.uid), payload);
      const createdSnap = await getDoc(doc(db, 'users', fbUser.uid));
      return mapUserDoc(createdSnap.data() as RawUserDoc);
    } catch (err) {
      // If another tab or listener created the profile at the exact same instant,
      // setDoc evaluates against allow update and rejects; read the created doc back cleanly.
      try {
        const retrySnap = await getDoc(doc(db, 'users', fbUser.uid));
        if (retrySnap.exists()) {
          return mapUserDoc(retrySnap.data() as RawUserDoc);
        }
      } catch {
        // ignore fallback read failure and surface original create error
      }
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
  })();

  inFlightUserProfilePromises.set(fbUser.uid, promise);
  try {
    return await promise;
  } finally {
    inFlightUserProfilePromises.delete(fbUser.uid);
  }
}

export async function updateUserProfileInFirestore(
  uid: string,
  updates: {
    fullName?: string;
    academicLevel?: AcademicLevel;
    needsOnboarding?: boolean;
    acceptTerms?: boolean;
    whatsappConfirmed?: boolean;
  }
): Promise<UserProfile> {
  const path = `users/${uid}`;
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.fullName !== undefined) {
    const clean = updates.fullName.trim().slice(0, 160);
    if (clean.length < 2) {
      throw new Error('Full name must be at least 2 characters.');
    }
    patch.fullName = clean;
  }
  if (updates.academicLevel !== undefined) {
    patch.academicLevel = normalizeAcademicLevel(updates.academicLevel);
  }
  if (updates.needsOnboarding !== undefined) {
    patch.needsOnboarding = updates.needsOnboarding;
  }
  if (updates.whatsappConfirmed !== undefined) {
    patch.whatsappConfirmed = updates.whatsappConfirmed;
  }
  if (updates.acceptTerms) {
    patch.termsAcceptedVersion = CURRENT_LEGAL_TERMS_VERSION;
    patch.termsAcceptedAt = serverTimestamp();
  }

  try {
    await updateDoc(doc(db, 'users', uid), patch);
    const snap = await getDoc(doc(db, 'users', uid));
    return mapUserDoc(snap.data() as RawUserDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

let seedCheckDone = false;
let inFlightSeedPromise: Promise<void> | null = null;

export async function ensureInitialCatalogSeededForAdmin(): Promise<void> {
  if (seedCheckDone) return;
  if (inFlightSeedPromise) return inFlightSeedPromise;
  inFlightSeedPromise = runInitialCatalogSeedForAdmin();
  try {
    await inFlightSeedPromise;
  } finally {
    inFlightSeedPromise = null;
  }
}

async function runInitialCatalogSeedForAdmin(): Promise<void> {
  if (seedCheckDone) return;

  let sentinelExists = false;
  try {
    const sentinel = await getDoc(doc(db, 'app_settings', 'initial_seed_v1'));
    sentinelExists = sentinel.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'app_settings/initial_seed_v1');
  }
  if (sentinelExists) {
    seedCheckDone = true;
    return;
  }

  let hasExistingSessions = false;
  try {
    const existingSessions = await getDocs(
      query(collection(db, 'academic_sessions'), limit(1))
    );
    hasExistingSessions = !existingSessions.empty;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'academic_sessions');
  }

  if (hasExistingSessions) {
    try {
      await setDoc(doc(db, 'app_settings', 'initial_seed_v1'), {
        key: 'initial_seed_v1',
        value: 'seeded',
        updatedAt: serverTimestamp(),
      });
      seedCheckDone = true;
      return;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'app_settings/initial_seed_v1');
    }
  }

  let hasExistingCourses = false;
  try {
    const existingCourses = await getDocs(query(collection(db, 'courses'), limit(1)));
    hasExistingCourses = !existingCourses.empty;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'courses');
  }

  const batch = writeBatch(db);
  const sessionId = 1;
  batch.set(doc(db, 'academic_sessions', String(sessionId)), {
    id: sessionId,
    name: '2026/2027',
    isCurrent: true,
    createdAt: serverTimestamp(),
  });

  if (!hasExistingCourses) {
    let courseIdCounter = 1;
    let lectureIdCounter = 1;
    let pdfIdCounter = 1;

    for (const level of ACADEMIC_LEVELS) {
      const levelCode = level.slice(0, 3);
      const levelCourses = SEED_COURSES_BY_LEVEL[level] || [];
      for (let cIdx = 0; cIdx < levelCourses.length; cIdx++) {
        const courseTpl = levelCourses[cIdx];
        const cId = courseIdCounter++;
        batch.set(doc(db, 'courses', String(cId)), {
          id: cId,
          sessionId,
          academicLevel: level,
          semesterNumber: courseTpl.semesterNumber,
          courseCode: courseTpl.courseCode,
          title: courseTpl.title,
          description: courseTpl.description,
          priceNgn: courseTpl.priceNgn,
          isActive: true,
          sortOrder: cIdx + 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const slugCode = courseTpl.courseCode.replace(/\s+/g, '_').toLowerCase();
        let firstLectureId: number | null = null;

        for (let i = 0; i < courseTpl.topics.length; i++) {
          const t = courseTpl.topics[i];
          const lId = lectureIdCounter++;
          if (i === 0) firstLectureId = lId;
          const audioName = `seed_${levelCode}_${slugCode}_t${i + 1}.wav`;
          const audioSizeBytes = 44 + Math.floor(16000 * t.durationSeconds) * 2;

          batch.set(doc(db, 'lectures', String(lId)), {
            id: lId,
            sessionId,
            courseId: cId,
            academicLevel: level,
            semesterNumber: courseTpl.semesterNumber,
            topicOrder: i + 1,
            courseCode: courseTpl.courseCode,
            topicTitle: t.topicTitle,
            description: t.description,
            durationSeconds: t.durationSeconds,
            audioFileName: audioName,
            audioMimeType: 'audio/wav',
            audioSizeBytes,
            videoFileName: null,
            videoMimeType: 'video/mp4',
            videoSizeBytes: 0,
            allowOfflineDownload: true,
            transcriptText: '',
            createdAt: serverTimestamp(),
          });

          const pId = pdfIdCounter++;
          const pdfTitle = `${courseTpl.courseCode}: ${t.topicTitle.replace(
            /^Topic \d+\s+—\s+/,
            ''
          )} Lecture Note`;
          const pdfFileName = `seed_${levelCode}_${slugCode}_t${i + 1}.pdf`;
          batch.set(doc(db, 'pdf_materials', String(pId)), {
            id: pId,
            sessionId,
            courseId: cId,
            academicLevel: level,
            semesterNumber: courseTpl.semesterNumber,
            lectureId: lId,
            title: pdfTitle,
            category: 'Lecture Note',
            fileName: pdfFileName,
            fileSizeBytes: 1200,
            createdAt: serverTimestamp(),
          });
        }

        if (cIdx === 0) {
          const pId = pdfIdCounter++;
          batch.set(doc(db, 'pdf_materials', String(pId)), {
            id: pId,
            sessionId,
            courseId: cId,
            academicLevel: level,
            semesterNumber: courseTpl.semesterNumber,
            lectureId: firstLectureId,
            title: `${courseTpl.courseCode} Comprehensive Lecture Note Pack`,
            category: 'Revision Material',
            fileName: `seed_${levelCode}_${slugCode}_revision.pdf`,
            fileSizeBytes: 1200,
            createdAt: serverTimestamp(),
          });
        }
      }
    }
  }

  batch.set(doc(db, 'app_settings', 'initial_seed_v1'), {
    key: 'initial_seed_v1',
    value: 'seeded',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    seedCheckDone = true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'app_settings/initial_seed_v1');
  }
}

// ==================== FIRESTORE MEDIA CHUNKS ====================

export async function uploadMediaChunksToFirestore(
  file: File,
  kind: 'audio' | 'video' | 'pdf' | 'image',
  courseDocId: string,
  onProgress?: (percent: number) => void
): Promise<{ fileName: string; sizeBytes: number; mimeType: string }> {
  const totalSizeBytes = file.size;
  if (totalSizeBytes <= 0) {
    throw new Error('Selected file is empty.');
  }

  const mimeType =
    file.type ||
    (kind === 'pdf'
      ? 'application/pdf'
      : kind === 'image'
        ? 'image/jpeg'
        : kind === 'video'
          ? 'video/mp4'
          : 'audio/mpeg');

  const safeFileName = sanitizeChunkFileName(kind, file.name);
  const totalChunks = Math.max(1, Math.ceil(totalSizeBytes / FIRESTORE_CHUNK_BYTES));
  const safeCourseDocId = String(courseDocId || '').slice(0, 64);

  let uploadedCount = 0;
  for (let startIdx = 0; startIdx < totalChunks; startIdx += CHUNK_BATCH_OPS) {
    const endIdx = Math.min(totalChunks, startIdx + CHUNK_BATCH_OPS);
    const batch = writeBatch(db);

    for (let idx = startIdx; idx < endIdx; idx++) {
      const byteStart = idx * FIRESTORE_CHUNK_BYTES;
      const byteEnd = Math.min(totalSizeBytes, byteStart + FIRESTORE_CHUNK_BYTES);
      const buf = await file.slice(byteStart, byteEnd).arrayBuffer();
      const dataBase64 = arrayBufferToBase64(buf);
      const chunkDocId = `${safeFileName}__${idx}`;

      batch.set(doc(db, 'media_chunks', chunkDocId), {
        fileName: safeFileName,
        courseDocId: safeCourseDocId,
        kind,
        chunkIndex: idx,
        totalChunks,
        mimeType: mimeType.slice(0, 100),
        totalSizeBytes,
        dataBase64,
        createdAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `media_chunks/${safeFileName}`);
    }

    uploadedCount = endIdx;
    if (onProgress) {
      onProgress(
        Math.min(99, Math.round((uploadedCount / totalChunks) * 100))
      );
    }
  }

  if (onProgress) onProgress(100);
  return {
    fileName: safeFileName,
    sizeBytes: totalSizeBytes,
    mimeType,
  };
}

export async function downloadMediaBlobFromFirestore(
  fileName: string,
  fallbackMime: string,
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const firstDocId = `${fileName}__0`;
  let firstSnap;
  try {
    firstSnap = await getDoc(doc(db, 'media_chunks', firstDocId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `media_chunks/${firstDocId}`);
  }

  if (!firstSnap.exists()) {
    throw new Error(
      'Media file is missing from cloud storage. Please ask your administrator to re-upload it.'
    );
  }

  const firstData = firstSnap.data() as {
    totalChunks: number;
    mimeType: string;
    dataBase64: string;
  };
  const totalChunks = Math.max(1, Number(firstData.totalChunks || 1));
  const mimeType = firstData.mimeType || fallbackMime || 'application/octet-stream';
  const parts: Uint8Array[] = new Array(totalChunks);
  parts[0] = base64ToUint8Array(firstData.dataBase64);

  if (onProgress) {
    onProgress(totalChunks === 1 ? 100 : Math.round((1 / totalChunks) * 100));
  }

  if (totalChunks > 1) {
    let completed = 1;
    const indices = Array.from({ length: totalChunks - 1 }, (_, i) => i + 1);
    const CONCURRENCY = 6;
    let cursor = 0;

    const runWorker = async () => {
      while (cursor < indices.length) {
        const idx = indices[cursor++];
        const chunkId = `${fileName}__${idx}`;
        let snap;
        try {
          snap = await getDoc(doc(db, 'media_chunks', chunkId));
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `media_chunks/${chunkId}`);
        }
        if (!snap.exists()) {
          throw new Error(`Missing media chunk ${idx + 1}/${totalChunks}.`);
        }
        parts[idx] = base64ToUint8Array(String(snap.data().dataBase64 || ''));
        completed += 1;
        if (onProgress) {
          onProgress(
            Math.min(99, Math.round((completed / totalChunks) * 100))
          );
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, indices.length) }, () =>
        runWorker()
      )
    );
  }

  const blob = new Blob(parts as BlobPart[], { type: mimeType });
  if (onProgress) onProgress(100);
  return { blob, mimeType };
}

export async function resolveLectureAudioBlob(
  lecture: LectureItem,
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const fileName = lecture.audioFileName;
  if (!fileName) {
    throw new Error('No audio file attached to this lecture.');
  }
  if (fileName.startsWith('seed_')) {
    if (onProgress) onProgress(100);
    const blob = getSeedLectureAudioBlob({
      academicLevel: lecture.academicLevel,
      courseCode: lecture.courseCode,
      topicOrder: lecture.topicOrder,
      durationSeconds: lecture.durationSeconds,
    });
    return { blob, mimeType: 'audio/wav' };
  }
  return await downloadMediaBlobFromFirestore(
    fileName,
    lecture.audioMimeType || 'audio/mpeg',
    onProgress
  );
}

export async function resolveLectureVideoBlob(
  lecture: LectureItem,
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const fileName = lecture.videoFileName;
  if (!fileName) {
    throw new Error('No video file attached to this lecture.');
  }
  return await downloadMediaBlobFromFirestore(
    fileName,
    lecture.videoMimeType || 'video/mp4',
    onProgress
  );
}

export async function resolvePdfBlob(
  pdf: PdfMaterialItem,
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const fileName = pdf.fileName;
  if (!fileName || fileName.startsWith('seed_')) {
    if (onProgress) onProgress(100);
    const blob = getSeedPdfBlobForMaterial({
      title: pdf.title,
      academicLevel: pdf.academicLevel,
      semesterNumber: pdf.semesterNumber,
      category: pdf.category,
    });
    return { blob, mimeType: 'application/pdf' };
  }
  return await downloadMediaBlobFromFirestore(
    fileName,
    'application/pdf',
    onProgress
  );
}

export async function deleteMediaChunksFromFirestore(
  fileName: string | null | undefined
): Promise<void> {
  if (!fileName || fileName.startsWith('seed_')) return;
  try {
    const firstSnap = await getDoc(doc(db, 'media_chunks', `${fileName}__0`));
    const totalChunks = firstSnap.exists()
      ? Math.max(1, Number(firstSnap.data().totalChunks || 1))
      : 1;
    const batch = writeBatch(db);
    for (let i = 0; i < totalChunks; i++) {
      batch.delete(doc(db, 'media_chunks', `${fileName}__${i}`));
    }
    await batch.commit();
  } catch {
    // non-fatal cleanup
  }
}

export async function checkChunkExists(
  fileName: string | null | undefined
): Promise<boolean> {
  if (!fileName) return false;
  if (fileName.startsWith('seed_')) return true;
  try {
    const snap = await getDoc(doc(db, 'media_chunks', `${fileName}__0`));
    return snap.exists();
  } catch {
    return false;
  }
}

// ==================== SHARED CATALOG QUERIES ====================

async function fetchAllSessions(): Promise<AcademicSession[]> {
  const path = 'academic_sessions';
  try {
    const snap = await getDocs(
      query(collection(db, path), orderBy('id', 'asc'), limit(50))
    );
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: Number(data.id),
        name: String(data.name),
        isCurrent: Boolean(data.isCurrent),
        createdAt: toIsoString(data.createdAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

function mapCourseDoc(data: Record<string, unknown>): CourseRow {
  return {
    id: Number(data.id),
    sessionId: Number(data.sessionId),
    academicLevel: String(data.academicLevel),
    semesterNumber: Number(data.semesterNumber) === 2 ? 2 : 1,
    courseCode: String(data.courseCode),
    title: String(data.title),
    description: String(data.description || ''),
    priceNgn: Number(data.priceNgn || 0),
    isActive: Boolean(data.isActive),
    sortOrder: Number(data.sortOrder || 1),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapLectureDoc(
  data: Record<string, unknown>,
  locked = false,
  progress: LectureProgressInfo | null = null
): LectureItem {
  const audioFileName =
    typeof data.audioFileName === 'string' && data.audioFileName
      ? data.audioFileName
      : null;
  const videoFileName =
    typeof data.videoFileName === 'string' && data.videoFileName
      ? data.videoFileName
      : null;
  const transcriptText = String(data.transcriptText || '');
  return {
    id: Number(data.id),
    sessionId: Number(data.sessionId),
    courseId: typeof data.courseId === 'number' ? data.courseId : null,
    academicLevel: String(data.academicLevel),
    semesterNumber: Number(data.semesterNumber) === 2 ? 2 : 1,
    topicOrder: Number(data.topicOrder || 1),
    courseCode: String(data.courseCode || 'PAD 101'),
    topicTitle: String(data.topicTitle || ''),
    description: String(data.description || ''),
    durationSeconds: Number(data.durationSeconds || 0),
    audioMimeType: String(data.audioMimeType || 'audio/wav'),
    audioSizeBytes: Number(data.audioSizeBytes || 0),
    videoMimeType: String(data.videoMimeType || 'video/mp4'),
    videoSizeBytes: Number(data.videoSizeBytes || 0),
    hasAudio: Boolean(audioFileName),
    hasVideo: Boolean(videoFileName),
    audioFileName,
    videoFileName,
    allowOfflineDownload: Boolean(data.allowOfflineDownload),
    locked,
    audioMissing: false,
    videoMissing: false,
    transcriptAvailable: transcriptText.trim().length > 0,
    transcriptText,
    progress,
  };
}

function mapPdfDoc(
  data: Record<string, unknown>,
  locked = false
): PdfMaterialItem {
  return {
    id: Number(data.id),
    sessionId: Number(data.sessionId),
    courseId: typeof data.courseId === 'number' ? data.courseId : null,
    academicLevel: String(data.academicLevel),
    semesterNumber: Number(data.semesterNumber) === 2 ? 2 : 1,
    lectureId: typeof data.lectureId === 'number' ? data.lectureId : null,
    title: String(data.title || ''),
    category: String(data.category || 'Lecture Note'),
    fileName: typeof data.fileName === 'string' ? data.fileName : null,
    fileSizeBytes: Number(data.fileSizeBytes || 0),
    locked,
  };
}

function mapPaymentDoc(data: Record<string, unknown>): PaymentRecord {
  return {
    id: Number(data.id),
    userUid: String(data.userUid || ''),
    userId: Number(data.userId || 1),
    sessionId: Number(data.sessionId || 1),
    courseId: typeof data.courseId === 'number' ? data.courseId : null,
    courseCode: typeof data.courseCode === 'string' ? data.courseCode : null,
    courseTitle: typeof data.courseTitle === 'string' ? data.courseTitle : null,
    studentName: typeof data.studentName === 'string' ? data.studentName : undefined,
    studentEmail:
      typeof data.studentEmail === 'string' ? data.studentEmail : undefined,
    academicLevel: String(data.academicLevel || '100 Level'),
    semesterNumber: Number(data.semesterNumber) === 2 ? 2 : 1,
    amountNgn: Number(data.amountNgn || 0),
    reference: String(data.reference || ''),
    provider: String(data.provider || 'Paystack'),
    status:
      data.status === 'verified' || data.status === 'failed'
        ? data.status
        : 'pending',
    paidAt: toNullableIsoString(data.paidAt),
    createdAt: toIsoString(data.createdAt),
  };
}

function mapNotificationDoc(data: Record<string, unknown>): NotificationItem {
  const validType =
    data.type === 'promotion' ||
    data.type === 'graduation' ||
    data.type === 'semester_active' ||
    data.type === 'course_active' ||
    data.type === 'payment'
      ? data.type
      : 'info';
  return {
    id: Number(data.id),
    userId: Number(data.userId || 1),
    title: String(data.title || ''),
    message: String(data.message || ''),
    type: validType,
    ctaLabel: typeof data.ctaLabel === 'string' ? data.ctaLabel : null,
    targetLevel: typeof data.targetLevel === 'string' ? data.targetLevel : null,
    isRead: Boolean(data.isRead),
    createdAt: toIsoString(data.createdAt),
  };
}

// ==================== STUDENT PORTAL API ====================

export async function getStudentDashboardData(
  user: UserProfile,
  requestedLevel?: string
): Promise<StudentDashboardPayload> {
  const sessions = await fetchAllSessions();
  const fallbackSession: AcademicSession = {
    id: 1,
    name: '2026/2027',
    isCurrent: true,
    createdAt: new Date().toISOString(),
  };
  const currentSession =
    sessions.find((s) => s.isCurrent) || sessions[0] || fallbackSession;
  const selectedSession =
    sessions.find((s) => s.id === user.currentSessionId) || currentSession;

  const accessibleLevels = getAccessibleLevels(user.academicLevel);
  const selectedLevel =
    requestedLevel && accessibleLevels.includes(requestedLevel)
      ? requestedLevel
      : accessibleLevels[0] || '100 Level';

  let levelCourses: CourseRow[] = [];
  let levelLectures: LectureItem[] = [];
  let levelPdfs: PdfMaterialItem[] = [];
  let unlockedCourseIds = new Set<number>();
  let progressMap = new Map<number, LectureProgressInfo>();
  let paymentRows: PaymentRecord[] = [];
  let notifRows: NotificationItem[] = [];

  try {
    const [
      coursesSnap,
      lecturesSnap,
      pdfsSnap,
      accessSnap,
      progressSnap,
      paymentsSnap,
      notifsSnap,
    ] = await Promise.all([
      getDocs(
        query(
          collection(db, 'courses'),
          where('academicLevel', '==', selectedLevel),
          limit(100)
        )
      ),
      getDocs(
        query(
          collection(db, 'lectures'),
          where('academicLevel', '==', selectedLevel),
          limit(300)
        )
      ),
      getDocs(
        query(
          collection(db, 'pdf_materials'),
          where('academicLevel', '==', selectedLevel),
          limit(300)
        )
      ),
      getDocs(
        query(
          collection(db, 'course_access'),
          where('userUid', '==', user.uid),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'lecture_progress'),
          where('userUid', '==', user.uid),
          limit(300)
        )
      ),
      getDocs(
        query(
          collection(db, 'payments'),
          where('userUid', '==', user.uid),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'notifications'),
          where('userUid', '==', user.uid),
          limit(100)
        )
      ),
    ]);

    levelCourses = coursesSnap.docs
      .map((d) => mapCourseDoc(d.data()))
      .filter((c) => c.sessionId === selectedSession.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);

    unlockedCourseIds = new Set(
      accessSnap.docs.map((d) => Number(d.data().courseId))
    );

    progressSnap.docs.forEach((d) => {
      const p = d.data();
      const lecId = Number(p.lectureId);
      progressMap.set(lecId, {
        positionSeconds: Number(p.positionSeconds || 0),
        status:
          p.status === 'completed' || p.status === 'in_progress'
            ? p.status
            : 'not_started',
        updatedAt: toNullableIsoString(p.updatedAt),
      });
    });

    levelLectures = lecturesSnap.docs
      .map((d) => {
        const raw = d.data();
        const lecId = Number(raw.id);
        return mapLectureDoc(raw, false, progressMap.get(lecId) || null);
      })
      .filter((l) => l.sessionId === selectedSession.id)
      .sort((a, b) => a.topicOrder - b.topicOrder || a.id - b.id);

    levelPdfs = pdfsSnap.docs
      .map((d) => mapPdfDoc(d.data(), false))
      .filter((p) => p.sessionId === selectedSession.id)
      .sort((a, b) => a.id - b.id);

    paymentRows = paymentsSnap.docs
      .map((d) => {
        const mapped = mapPaymentDoc(d.data());
        const sess = sessions.find((s) => s.id === mapped.sessionId);
        return {
          ...mapped,
          sessionName: sess?.name || currentSession.name,
        };
      })
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

    notifRows = notifsSnap.docs
      .map((d) => mapNotificationDoc(d.data()))
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'student_dashboard');
  }

  const courseBlocks: CourseBlock[] = levelCourses.map((course) => {
    const isPaid = unlockedCourseIds.has(course.id);
    const accessStatus: CourseBlock['accessStatus'] = isPaid
      ? 'paid'
      : course.isActive
        ? 'available'
        : 'not_activated';

    const courseLectures = levelLectures
      .filter((l) => l.courseId === course.id)
      .map((l) => ({
        ...l,
        courseTitle: course.title,
        locked: !isPaid,
      }));

    const coursePdfs = levelPdfs
      .filter((p) => p.courseId === course.id)
      .map((p) => ({
        ...p,
        courseCode: course.courseCode,
        courseTitle: course.title,
        locked: !isPaid,
      }));

    return {
      ...course,
      isPaid,
      accessStatus,
      lectureCount: courseLectures.length,
      audioCount: courseLectures.filter((l) => l.hasAudio).length,
      videoCount: courseLectures.filter((l) => l.hasVideo).length,
      pdfCount: coursePdfs.length,
      totalDurationSeconds: courseLectures.reduce(
        (sum, l) => sum + (l.durationSeconds || 0),
        0
      ),
      lectures: courseLectures,
      pdfs: coursePdfs,
    };
  });

  return {
    user,
    currentSession,
    selectedSession,
    selectedLevel,
    accessibleLevels,
    sessions: sessions.length > 0 ? sessions : [fallbackSession],
    courses: courseBlocks,
    payments: paymentRows,
    notifications: notifRows,
  };
}

export async function saveLectureProgressToFirestore(
  user: UserProfile,
  lectureId: number,
  positionSeconds: number,
  status: 'not_started' | 'in_progress' | 'completed'
): Promise<void> {
  const docId = `${user.uid}__${lectureId}`;
  const path = `lecture_progress/${docId}`;
  const ref = doc(db, 'lecture_progress', docId);
  const rounded = Math.max(0, Math.floor(positionSeconds));
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        positionSeconds: rounded,
        status,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        userUid: user.uid,
        userId: user.id,
        lectureId,
        lectureDocId: String(lectureId),
        positionSeconds: rounded,
        status,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function markNotificationReadInFirestore(
  notificationId: number
): Promise<void> {
  const path = `notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'notifications', String(notificationId)), {
      isRead: true,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markAllNotificationsReadInFirestore(
  uid: string
): Promise<void> {
  const path = 'notifications';
  try {
    const snap = await getDocs(
      query(
        collection(db, 'notifications'),
        where('userUid', '==', uid),
        where('isRead', '==', false),
        limit(100)
      )
    );
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.update(d.ref, { isRead: true }));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ==================== PAYMENTS & ATOMIC UNLOCK ====================

export async function createPendingCoursePayment(
  user: UserProfile,
  course: CourseBlock,
  sessionId: number
): Promise<PaymentRecord> {
  // Check if course_access already exists
  const accessDocId = `${user.uid}__${course.id}`;
  try {
    const accessSnap = await getDoc(doc(db, 'course_access', accessDocId));
    if (accessSnap.exists()) {
      const existingData = accessSnap.data();
      const existingRef = String(existingData.paymentReference || '');
      let existingPayment: PaymentRecord | undefined;
      if (existingRef) {
        const paySnap = await getDoc(doc(db, 'payments', existingRef));
        if (paySnap.exists()) {
          existingPayment = mapPaymentDoc(paySnap.data());
        }
      }
      const err = new Error('This course is already unlocked for your account.') as Error & {
        alreadyPaid?: boolean;
        payment?: PaymentRecord;
      };
      err.alreadyPaid = true;
      err.payment = existingPayment;
      throw err;
    }
  } catch (err) {
    if ((err as { alreadyPaid?: boolean }).alreadyPaid) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, `course_access/${accessDocId}`);
  }

  const randHex = Array.from(crypto.getRandomValues(new Uint8Array(3)))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
  const reference = `PAD-${Date.now()}-${randHex}`;
  const paymentNumericId = generateNumericId();
  const path = `payments/${reference}`;

  const docPayload = {
    id: paymentNumericId,
    userUid: user.uid,
    userId: user.id,
    studentName: user.fullName.slice(0, 160),
    studentEmail: user.email.slice(0, 254),
    sessionId,
    courseId: course.id,
    courseDocId: String(course.id),
    courseCode: course.courseCode.slice(0, 32),
    courseTitle: course.title.slice(0, 200),
    academicLevel: course.academicLevel,
    semesterNumber: course.semesterNumber,
    amountNgn: course.priceNgn,
    reference,
    provider: 'Paystack',
    status: 'pending',
    noRefundAcceptedAt: serverTimestamp(),
    paidAt: null,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'payments', reference), docPayload);
    const saved = await getDoc(doc(db, 'payments', reference));
    return mapPaymentDoc(saved.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function getPendingPaymentByReference(
  reference: string,
  userUid?: string
): Promise<PaymentRecord | null> {
  try {
    if (userUid) {
      const qSnap = await getDocs(
        query(
          collection(db, 'payments'),
          where('userUid', '==', userUid),
          where('reference', '==', reference),
          limit(1)
        )
      );
      if (qSnap.empty) return null;
      return mapPaymentDoc(qSnap.docs[0].data());
    }
    const snap = await getDoc(doc(db, 'payments', reference));
    if (!snap.exists()) return null;
    return mapPaymentDoc(snap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `payments/${reference}`);
  }
}

export async function verifyAndUnlockCourseInFirestore(
  user: UserProfile,
  reference: string
): Promise<PaymentRecord> {
  const paymentRef = doc(db, 'payments', reference);
  let paySnap;
  try {
    paySnap = await getDoc(paymentRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `payments/${reference}`);
  }
  if (!paySnap.exists()) {
    throw new Error('Payment record not found.');
  }
  const payment = mapPaymentDoc(paySnap.data());
  if (payment.status === 'verified') {
    return payment;
  }

  const courseDocId = String(payment.courseId || '');
  if (!courseDocId) {
    throw new Error('Course reference missing on payment.');
  }

  const accessDocId = `${user.uid}__${courseDocId}`;
  const notifId = generateNumericId();
  const batch = writeBatch(db);

  batch.update(paymentRef, {
    status: 'verified',
    paidAt: serverTimestamp(),
  });

  batch.set(doc(db, 'course_access', accessDocId), {
    userUid: user.uid,
    userId: user.id,
    courseId: payment.courseId,
    courseDocId,
    sessionId: payment.sessionId,
    paymentReference: payment.reference,
    grantedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', String(notifId)), {
    id: notifId,
    userUid: user.uid,
    userId: user.id,
    title: `Course Unlocked: ${payment.courseCode || 'Public Admin'}`,
    message: `Your payment of ₦${payment.amountNgn.toLocaleString()} for ${
      payment.courseCode || 'your course'
    }${payment.courseTitle ? ` — ${payment.courseTitle}` : ''} has been verified. Reference: ${payment.reference}.`,
    type: 'payment',
    ctaLabel: 'Start Learning',
    targetLevel: payment.academicLevel,
    isRead: false,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    const updated = await getDoc(paymentRef);
    return mapPaymentDoc(updated.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `payments/${reference}`);
  }
}

// ==================== ADMIN PORTAL API ====================

export async function getAdminOverviewData(): Promise<AdminOverviewPayload> {
  try {
    const [
      sessions,
      usersSnap,
      coursesSnap,
      lecturesSnap,
      pdfsSnap,
      paymentsSnap,
      textbooksSnap,
      resetSettingSnap,
    ] = await Promise.all([
      fetchAllSessions(),
      getDocs(
        query(collection(db, 'users'), where('role', '==', 'student'), limit(500))
      ),
      getDocs(query(collection(db, 'courses'), limit(500))),
      getDocs(query(collection(db, 'lectures'), limit(500))),
      getDocs(query(collection(db, 'pdf_materials'), limit(500))),
      getDocs(query(collection(db, 'payments'), limit(500))),
      getDocs(query(collection(db, 'textbook_images'), limit(500))),
      getDoc(doc(db, 'app_settings', 'revenue_reset')),
    ]);

    const fallbackSession: AcademicSession = {
      id: 1,
      name: '2026/2027',
      isCurrent: true,
      createdAt: new Date().toISOString(),
    };
    const currentSession =
      sessions.find((s) => s.isCurrent) || sessions[0] || fallbackSession;

    const levelCounts: Record<string, number> = {
      '100 Level': 0,
      '200 Level': 0,
      '300 Level': 0,
      '400 Level': 0,
      Graduated: 0,
    };
    usersSnap.docs.forEach((d) => {
      const lvl = String(d.data().academicLevel || '100 Level');
      levelCounts[lvl] = (levelCounts[lvl] || 0) + 1;
    });

    const revenueResetAt = resetSettingSnap.exists()
      ? String(resetSettingSnap.data().value || '') || null
      : null;
    const resetCutoffMs = revenueResetAt ? new Date(revenueResetAt).getTime() : 0;

    const allPayments = paymentsSnap.docs
      .map((d) => mapPaymentDoc(d.data()))
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    const verifiedPayments = allPayments.filter((p) => p.status === 'verified');
    const totalRevenueNgn = verifiedPayments
      .filter((p) => {
        if (!resetCutoffMs) return true;
        const paidMs = p.paidAt
          ? new Date(p.paidAt).getTime()
          : new Date(p.createdAt).getTime();
        return paidMs > resetCutoffMs;
      })
      .reduce((sum, p) => sum + p.amountNgn, 0);

    const allCourses = coursesSnap.docs
      .map((d) => mapCourseDoc(d.data()))
      .filter((c) => c.sessionId === currentSession.id);
    const activeCourses = allCourses.filter((c) => c.isActive);

    const transcribedCount = lecturesSnap.docs.filter(
      (d) => String(d.data().transcriptText || '').trim().length > 0
    ).length;

    return {
      stats: {
        totalStudents: usersSnap.size,
        levelCounts,
        totalVerifiedPayments: verifiedPayments.length,
        totalRevenueNgn,
        totalLectures: lecturesSnap.size,
        totalPdfs: pdfsSnap.size,
        activeSemestersCount: activeCourses.length,
        activeCoursesCount: activeCourses.length,
        totalCoursesCount: allCourses.length,
        totalTextbookPages: textbooksSnap.size,
        totalCbtExams: 0,
        transcribedLecturesCount: transcribedCount,
        revenueResetAt,
      },
      currentSession,
      sessions: sessions.length > 0 ? sessions : [fallbackSession],
      activeSemesters: [],
      activeCourses,
      recentPayments: allPayments.slice(0, 12),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'admin_overview');
  }
}

export async function getAdminCoursesData(
  sessionId: number,
  academicLevel?: string
): Promise<CourseRow[]> {
  try {
    const qConstraints = [
      where('sessionId', '==', sessionId),
      limit(300),
    ];
    const [coursesSnap, lecturesSnap, pdfsSnap] = await Promise.all([
      getDocs(
        academicLevel
          ? query(
              collection(db, 'courses'),
              where('sessionId', '==', sessionId),
              where('academicLevel', '==', academicLevel),
              limit(200)
            )
          : query(collection(db, 'courses'), ...qConstraints)
      ),
      getDocs(
        academicLevel
          ? query(
              collection(db, 'lectures'),
              where('sessionId', '==', sessionId),
              where('academicLevel', '==', academicLevel),
              limit(300)
            )
          : query(
              collection(db, 'lectures'),
              where('sessionId', '==', sessionId),
              limit(400)
            )
      ),
      getDocs(
        academicLevel
          ? query(
              collection(db, 'pdf_materials'),
              where('sessionId', '==', sessionId),
              where('academicLevel', '==', academicLevel),
              limit(300)
            )
          : query(
              collection(db, 'pdf_materials'),
              where('sessionId', '==', sessionId),
              limit(400)
            )
      ),
    ]);

    const lecs = lecturesSnap.docs.map((d) => mapLectureDoc(d.data()));
    const pdfs = pdfsSnap.docs.map((d) => mapPdfDoc(d.data()));

    return coursesSnap.docs
      .map((d) => {
        const base = mapCourseDoc(d.data());
        const cLecs = lecs.filter((l) => l.courseId === base.id);
        const cPdfs = pdfs.filter((p) => p.courseId === base.id);
        return {
          ...base,
          lectureCount: cLecs.length,
          audioCount: cLecs.filter((l) => l.hasAudio).length,
          videoCount: cLecs.filter((l) => l.hasVideo).length,
          pdfCount: cPdfs.length,
          totalDurationSeconds: cLecs.reduce(
            (sum, l) => sum + l.durationSeconds,
            0
          ),
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'courses');
  }
}

export async function createAdminCourseInFirestore(input: {
  sessionId: number;
  academicLevel: string;
  semesterNumber: 1 | 2;
  courseCode: string;
  title: string;
  description: string;
  priceNgn: number;
  isActive: boolean;
}): Promise<CourseRow> {
  const existing = await getAdminCoursesData(input.sessionId, input.academicLevel);
  const nextOrder =
    existing.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
  const id = generateNumericId();
  const payload = {
    id,
    sessionId: input.sessionId,
    academicLevel: normalizeAcademicLevel(input.academicLevel),
    semesterNumber: input.semesterNumber === 2 ? 2 : 1,
    courseCode: input.courseCode.trim().toUpperCase().slice(0, 32),
    title: input.title.trim().slice(0, 200),
    description: input.description.trim().slice(0, 2000),
    priceNgn: Math.max(0, Math.min(1_000_000, Math.floor(input.priceNgn))),
    isActive: Boolean(input.isActive),
    sortOrder: nextOrder,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'courses', String(id)), payload);
    const snap = await getDoc(doc(db, 'courses', String(id)));
    return mapCourseDoc(snap.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `courses/${id}`);
  }
}

export async function updateAdminCourseInFirestore(
  courseId: number,
  updates: Partial<{
    courseCode: string;
    title: string;
    description: string;
    priceNgn: number;
    semesterNumber: number;
    isActive: boolean;
    sortOrder: number;
  }>
): Promise<void> {
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.courseCode !== undefined) {
    patch.courseCode = updates.courseCode.trim().toUpperCase().slice(0, 32);
  }
  if (updates.title !== undefined) {
    patch.title = updates.title.trim().slice(0, 200);
  }
  if (updates.description !== undefined) {
    patch.description = updates.description.trim().slice(0, 2000);
  }
  if (updates.priceNgn !== undefined) {
    patch.priceNgn = Math.max(0, Math.min(1_000_000, Math.floor(updates.priceNgn)));
  }
  if (updates.semesterNumber !== undefined) {
    patch.semesterNumber = updates.semesterNumber === 2 ? 2 : 1;
  }
  if (updates.isActive !== undefined) {
    patch.isActive = Boolean(updates.isActive);
  }
  if (updates.sortOrder !== undefined) {
    patch.sortOrder = Math.max(0, Math.floor(updates.sortOrder));
  }

  try {
    await updateDoc(doc(db, 'courses', String(courseId)), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `courses/${courseId}`);
  }
}

export async function reorderAdminCoursesInFirestore(
  orderedIds: number[]
): Promise<void> {
  try {
    const batch = writeBatch(db);
    orderedIds.forEach((id, idx) => {
      batch.update(doc(db, 'courses', String(id)), {
        sortOrder: idx + 1,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'courses');
  }
}

export async function deleteAdminCourseInFirestore(
  courseId: number
): Promise<void> {
  try {
    const [lecsSnap, pdfsSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'lectures'),
          where('courseId', '==', courseId),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'pdf_materials'),
          where('courseId', '==', courseId),
          limit(200)
        )
      ),
    ]);

    for (const d of lecsSnap.docs) {
      const data = d.data();
      await deleteMediaChunksFromFirestore(data.audioFileName);
      await deleteMediaChunksFromFirestore(data.videoFileName);
    }
    for (const d of pdfsSnap.docs) {
      await deleteMediaChunksFromFirestore(d.data().fileName);
    }

    const batch = writeBatch(db);
    lecsSnap.docs.forEach((d) => batch.delete(d.ref));
    pdfsSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'courses', String(courseId)));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `courses/${courseId}`);
  }
}

export async function createAdminSessionInFirestore(
  name: string,
  setAsCurrent = true
): Promise<AcademicSession> {
  const cleanName = name.trim().slice(0, 40);
  if (cleanName.length < 4) {
    throw new Error('Session name must be at least 4 characters (e.g. 2027/2028).');
  }

  const existing = await fetchAllSessions();
  const prevCurrent = existing.find((s) => s.isCurrent) || existing[0];
  const id = generateNumericId();

  const batch = writeBatch(db);
  if (setAsCurrent) {
    existing.forEach((s) => {
      if (s.isCurrent) {
        batch.update(doc(db, 'academic_sessions', String(s.id)), {
          isCurrent: false,
        });
      }
    });
  }

  batch.set(doc(db, 'academic_sessions', String(id)), {
    id,
    name: cleanName,
    isCurrent: setAsCurrent,
    createdAt: serverTimestamp(),
  });

  if (prevCurrent) {
    const prevCourses = await getAdminCoursesData(prevCurrent.id);
    prevCourses.forEach((c) => {
      const clonedCourseId = generateNumericId();
      batch.set(doc(db, 'courses', String(clonedCourseId)), {
        id: clonedCourseId,
        sessionId: id,
        academicLevel: c.academicLevel,
        semesterNumber: c.semesterNumber,
        courseCode: c.courseCode,
        title: c.title,
        description: c.description,
        priceNgn: c.priceNgn,
        isActive: c.isActive,
        sortOrder: c.sortOrder,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  }

  try {
    await batch.commit();
    const snap = await getDoc(doc(db, 'academic_sessions', String(id)));
    const data = snap.data() as Record<string, unknown>;
    return {
      id: Number(data.id),
      name: String(data.name),
      isCurrent: Boolean(data.isCurrent),
      createdAt: toIsoString(data.createdAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `academic_sessions/${id}`);
  }
}

export async function graduateEveryoneAndPromoteInFirestore(
  targetSessionName?: string
): Promise<{
  session: AcademicSession;
  summary: {
    promotedTo200: number;
    promotedTo300: number;
    promotedTo400: number;
    graduated: number;
  };
}> {
  const sessions = await fetchAllSessions();
  const current = sessions.find((s) => s.isCurrent) || sessions[0];
  let nextName = targetSessionName?.trim() || '';
  if (!nextName) {
    const match = current?.name.match(/^(\d{4})\/(\d{4})$/);
    if (match) {
      nextName = `${Number(match[1]) + 1}/${Number(match[2]) + 1}`;
    } else {
      nextName = `${new Date().getFullYear()}/${new Date().getFullYear() + 1}`;
    }
  }

  const nextSession = await createAdminSessionInFirestore(nextName, true);
  const studentsSnap = await getDocs(
    query(collection(db, 'users'), where('role', '==', 'student'), limit(500))
  );

  let promotedTo200 = 0;
  let promotedTo300 = 0;
  let promotedTo400 = 0;
  let graduated = 0;

  const docs = studentsSnap.docs;
  for (let i = 0; i < docs.length; i += 150) {
    const slice = docs.slice(i, i + 150);
    const batch = writeBatch(db);
    for (const d of slice) {
      const stu = mapUserDoc(d.data() as RawUserDoc);
      let nextLevel: AcademicLevel = stu.academicLevel;
      let notifTitle = '';
      let notifMsg = '';
      let notifType: 'promotion' | 'graduation' = 'promotion';

      if (stu.academicLevel === '100 Level') {
        nextLevel = '200 Level';
        promotedTo200++;
        notifTitle = `Promoted to 200 Level (${nextSession.name})`;
        notifMsg = `Congratulations! You have been promoted to 200 Level for the ${nextSession.name} session.`;
      } else if (stu.academicLevel === '200 Level') {
        nextLevel = '300 Level';
        promotedTo300++;
        notifTitle = `Promoted to 300 Level (${nextSession.name})`;
        notifMsg = `Congratulations! You have been promoted to 300 Level for the ${nextSession.name} session.`;
      } else if (stu.academicLevel === '300 Level') {
        nextLevel = '400 Level';
        promotedTo400++;
        notifTitle = `Promoted to 400 Level (${nextSession.name})`;
        notifMsg = `Congratulations! You have been promoted to 400 Level for the ${nextSession.name} session.`;
      } else if (stu.academicLevel === '400 Level') {
        nextLevel = 'Graduated';
        graduated++;
        notifType = 'graduation';
        notifTitle = `Congratulations on Your Graduation!`;
        notifMsg = `You have graduated from the 400 Level Public Administration program. Alumni archive access remains open for your account.`;
      } else {
        continue;
      }

      batch.update(d.ref, {
        academicLevel: nextLevel,
        currentSessionId: nextSession.id,
        updatedAt: serverTimestamp(),
      });

      const nId = generateNumericId();
      batch.set(doc(db, 'notifications', String(nId)), {
        id: nId,
        userUid: stu.uid,
        userId: stu.id,
        title: notifTitle,
        message: notifMsg,
        type: notifType,
        ctaLabel: 'Open Courses',
        targetLevel: nextLevel === 'Graduated' ? '400 Level' : nextLevel,
        isRead: false,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  return {
    session: nextSession,
    summary: { promotedTo200, promotedTo300, promotedTo400, graduated },
  };
}

// ==================== LECTURES & PDFS (ADMIN) ====================

export async function getAdminLecturesForCourse(
  courseId: number
): Promise<LectureItem[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'lectures'),
        where('courseId', '==', courseId),
        limit(200)
      )
    );
    const list = snap.docs
      .map((d) => mapLectureDoc(d.data()))
      .sort((a, b) => a.topicOrder - b.topicOrder || a.id - b.id);

    await Promise.all(
      list.map(async (lec) => {
        if (lec.audioFileName && !lec.audioFileName.startsWith('seed_')) {
          lec.audioMissing = !(await checkChunkExists(lec.audioFileName));
        }
        if (lec.videoFileName && !lec.videoFileName.startsWith('seed_')) {
          lec.videoMissing = !(await checkChunkExists(lec.videoFileName));
        }
      })
    );
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'lectures');
  }
}

export async function createAdminLectureInFirestore(input: {
  sessionId: number;
  courseId: number;
  academicLevel: string;
  semesterNumber: 1 | 2;
  courseCode: string;
  topicTitle: string;
  description: string;
  durationSeconds: number;
  allowOfflineDownload: boolean;
  audioFileName?: string | null;
  audioMimeType?: string;
  audioSizeBytes?: number;
  videoFileName?: string | null;
  videoMimeType?: string;
  videoSizeBytes?: number;
}): Promise<LectureItem> {
  const existing = await getAdminLecturesForCourse(input.courseId);
  const nextOrder =
    existing.reduce((max, l) => Math.max(max, l.topicOrder), 0) + 1;
  const id = generateNumericId();
  const payload = {
    id,
    sessionId: input.sessionId,
    courseId: input.courseId,
    academicLevel: normalizeAcademicLevel(input.academicLevel),
    semesterNumber: input.semesterNumber === 2 ? 2 : 1,
    topicOrder: nextOrder,
    courseCode: input.courseCode.trim().toUpperCase().slice(0, 32),
    topicTitle: input.topicTitle.trim().slice(0, 240),
    description: input.description.trim().slice(0, 3000),
    durationSeconds: Math.max(0, Math.floor(input.durationSeconds || 0)),
    audioFileName: input.audioFileName || null,
    audioMimeType: (input.audioMimeType || 'audio/mpeg').slice(0, 80),
    audioSizeBytes: Math.max(0, Math.floor(input.audioSizeBytes || 0)),
    videoFileName: input.videoFileName || null,
    videoMimeType: (input.videoMimeType || 'video/mp4').slice(0, 80),
    videoSizeBytes: Math.max(0, Math.floor(input.videoSizeBytes || 0)),
    allowOfflineDownload: Boolean(input.allowOfflineDownload),
    transcriptText: '',
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'lectures', String(id)), payload);
    const snap = await getDoc(doc(db, 'lectures', String(id)));
    return mapLectureDoc(snap.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `lectures/${id}`);
  }
}

export async function updateAdminLectureInFirestore(
  lectureId: number,
  updates: {
    courseCode?: string;
    topicTitle?: string;
    description?: string;
    durationSeconds?: number;
    allowOfflineDownload?: boolean;
    audioFileName?: string | null;
    audioMimeType?: string;
    audioSizeBytes?: number;
    videoFileName?: string | null;
    videoMimeType?: string;
    videoSizeBytes?: number;
    clearAudio?: boolean;
    clearVideo?: boolean;
    transcriptText?: string;
  }
): Promise<void> {
  const ref = doc(db, 'lectures', String(lectureId));
  let prevData: Record<string, unknown> = {};
  try {
    const prevSnap = await getDoc(ref);
    if (prevSnap.exists()) prevData = prevSnap.data();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `lectures/${lectureId}`);
  }

  const patch: Record<string, unknown> = {};
  if (updates.courseCode !== undefined) {
    patch.courseCode = updates.courseCode.trim().toUpperCase().slice(0, 32);
  }
  if (updates.topicTitle !== undefined) {
    patch.topicTitle = updates.topicTitle.trim().slice(0, 240);
  }
  if (updates.description !== undefined) {
    patch.description = updates.description.trim().slice(0, 3000);
  }
  if (updates.durationSeconds !== undefined) {
    patch.durationSeconds = Math.max(0, Math.floor(updates.durationSeconds));
  }
  if (updates.allowOfflineDownload !== undefined) {
    patch.allowOfflineDownload = Boolean(updates.allowOfflineDownload);
  }
  if (updates.transcriptText !== undefined) {
    patch.transcriptText = updates.transcriptText.slice(0, 39500);
  }

  if (updates.audioFileName) {
    if (
      typeof prevData.audioFileName === 'string' &&
      prevData.audioFileName !== updates.audioFileName
    ) {
      await deleteMediaChunksFromFirestore(prevData.audioFileName);
    }
    patch.audioFileName = updates.audioFileName;
    patch.audioMimeType = (updates.audioMimeType || 'audio/mpeg').slice(0, 80);
    patch.audioSizeBytes = Math.max(0, Math.floor(updates.audioSizeBytes || 0));
  } else if (updates.clearAudio) {
    if (typeof prevData.audioFileName === 'string') {
      await deleteMediaChunksFromFirestore(prevData.audioFileName);
    }
    patch.audioFileName = null;
    patch.audioSizeBytes = 0;
  }

  if (updates.videoFileName) {
    if (
      typeof prevData.videoFileName === 'string' &&
      prevData.videoFileName !== updates.videoFileName
    ) {
      await deleteMediaChunksFromFirestore(prevData.videoFileName);
    }
    patch.videoFileName = updates.videoFileName;
    patch.videoMimeType = (updates.videoMimeType || 'video/mp4').slice(0, 80);
    patch.videoSizeBytes = Math.max(0, Math.floor(updates.videoSizeBytes || 0));
  } else if (updates.clearVideo) {
    if (typeof prevData.videoFileName === 'string') {
      await deleteMediaChunksFromFirestore(prevData.videoFileName);
    }
    patch.videoFileName = null;
    patch.videoSizeBytes = 0;
  }

  try {
    await updateDoc(ref, patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `lectures/${lectureId}`);
  }
}

export async function reorderAdminLecturesInFirestore(
  orderedIds: number[]
): Promise<void> {
  try {
    const batch = writeBatch(db);
    orderedIds.forEach((id, idx) => {
      batch.update(doc(db, 'lectures', String(id)), {
        topicOrder: idx + 1,
      });
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'lectures');
  }
}

export async function deleteAdminLectureInFirestore(
  lectureId: number
): Promise<void> {
  const ref = doc(db, 'lectures', String(lectureId));
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      await deleteMediaChunksFromFirestore(data.audioFileName);
      await deleteMediaChunksFromFirestore(data.videoFileName);
    }
    await deleteDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `lectures/${lectureId}`);
  }
}

export async function removeMissingLecturesInFirestore(
  sessionId: number,
  academicLevel: string
): Promise<number> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'lectures'),
        where('sessionId', '==', sessionId),
        where('academicLevel', '==', academicLevel),
        limit(300)
      )
    );
    let deletedCount = 0;
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      const data = d.data();
      const audioName =
        typeof data.audioFileName === 'string' ? data.audioFileName : null;
      const videoName =
        typeof data.videoFileName === 'string' ? data.videoFileName : null;
      const audioOk = audioName ? await checkChunkExists(audioName) : false;
      const videoOk = videoName ? await checkChunkExists(videoName) : false;
      if (!audioOk && !videoOk) {
        batch.delete(d.ref);
        deletedCount++;
      }
    }
    if (deletedCount > 0) {
      await batch.commit();
    }
    return deletedCount;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'lectures');
  }
}

export async function getAdminPdfsForCourse(
  courseId: number
): Promise<PdfMaterialItem[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'pdf_materials'),
        where('courseId', '==', courseId),
        limit(200)
      )
    );
    return snap.docs
      .map((d) => mapPdfDoc(d.data()))
      .sort((a, b) => a.id - b.id);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'pdf_materials');
  }
}

export async function createAdminPdfInFirestore(input: {
  sessionId: number;
  courseId: number;
  academicLevel: string;
  semesterNumber: 1 | 2;
  lectureId: number | null;
  title: string;
  category: string;
  fileName: string;
  fileSizeBytes: number;
}): Promise<PdfMaterialItem> {
  const id = generateNumericId();
  const payload = {
    id,
    sessionId: input.sessionId,
    courseId: input.courseId,
    academicLevel: normalizeAcademicLevel(input.academicLevel),
    semesterNumber: input.semesterNumber === 2 ? 2 : 1,
    lectureId: input.lectureId || null,
    title: input.title.trim().slice(0, 240),
    category: (input.category.trim() || 'Lecture Note').slice(0, 80),
    fileName: input.fileName.slice(0, 180),
    fileSizeBytes: Math.max(0, Math.floor(input.fileSizeBytes || 0)),
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'pdf_materials', String(id)), payload);
    const snap = await getDoc(doc(db, 'pdf_materials', String(id)));
    return mapPdfDoc(snap.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `pdf_materials/${id}`);
  }
}

export async function deleteAdminPdfInFirestore(pdfId: number): Promise<void> {
  const ref = doc(db, 'pdf_materials', String(pdfId));
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await deleteMediaChunksFromFirestore(snap.data().fileName);
    }
    await deleteDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `pdf_materials/${pdfId}`);
  }
}

// ==================== STUDENTS, PAYMENTS & REVENUE RESET (ADMIN) ====================

export async function getAdminStudentsData(
  search?: string,
  level?: string
): Promise<StudentRow[]> {
  try {
    const [usersSnap, paymentsSnap, accessSnap, progressSnap] = await Promise.all([
      getDocs(
        query(collection(db, 'users'), where('role', '==', 'student'), limit(500))
      ),
      getDocs(
        query(
          collection(db, 'payments'),
          where('status', '==', 'verified'),
          limit(500)
        )
      ),
      getDocs(query(collection(db, 'course_access'), limit(500))),
      getDocs(
        query(
          collection(db, 'lecture_progress'),
          where('status', '==', 'completed'),
          limit(500)
        )
      ),
    ]);

    const payByUid = new Map<string, number>();
    paymentsSnap.docs.forEach((d) => {
      const p = d.data();
      const uid = String(p.userUid || '');
      if (!uid) return;
      payByUid.set(uid, (payByUid.get(uid) || 0) + Number(p.amountNgn || 0));
    });

    const accessByUid = new Map<string, number>();
    accessSnap.docs.forEach((d) => {
      const uid = String(d.data().userUid || '');
      if (!uid) return;
      accessByUid.set(uid, (accessByUid.get(uid) || 0) + 1);
    });

    const completedByUid = new Map<string, number>();
    progressSnap.docs.forEach((d) => {
      const uid = String(d.data().userUid || '');
      if (!uid) return;
      completedByUid.set(uid, (completedByUid.get(uid) || 0) + 1);
    });

    const q = (search || '').trim().toLowerCase();
    return usersSnap.docs
      .map((d) => {
        const u = mapUserDoc(d.data() as RawUserDoc);
        return {
          ...u,
          purchasedCoursesCount: accessByUid.get(u.uid) || 0,
          totalPaidNgn: payByUid.get(u.uid) || 0,
          completedLecturesCount: completedByUid.get(u.uid) || 0,
        };
      })
      .filter((s) => {
        if (level && level !== 'ALL' && s.academicLevel !== level) return false;
        if (!q) return true;
        return (
          s.fullName.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function inspectAdminStudentInFirestore(studentUid: string): Promise<{
  student: UserProfile;
  payments: PaymentRecord[];
  progress: Array<{
    lectureId: number;
    status: string;
    positionSeconds: number;
    topicTitle: string;
    academicLevel: string;
    semesterNumber: number;
  }>;
}> {
  try {
    const [stuSnap, paySnap, progSnap, sessions] = await Promise.all([
      getDoc(doc(db, 'users', studentUid)),
      getDocs(
        query(
          collection(db, 'payments'),
          where('userUid', '==', studentUid),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'lecture_progress'),
          where('userUid', '==', studentUid),
          limit(200)
        )
      ),
      fetchAllSessions(),
    ]);

    if (!stuSnap.exists()) {
      throw new Error('Student profile not found.');
    }
    const student = mapUserDoc(stuSnap.data() as RawUserDoc);
    const payments = paySnap.docs
      .map((d) => {
        const mapped = mapPaymentDoc(d.data());
        const sess = sessions.find((s) => s.id === mapped.sessionId);
        return {
          ...mapped,
          sessionName: sess?.name || '2026/2027',
        };
      })
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

    const progDocs = progSnap.docs.map((d) => d.data());
    const progress = await Promise.all(
      progDocs.map(async (p) => {
        const lecId = Number(p.lectureId);
        let topicTitle = `Lecture #${lecId}`;
        let academicLevel = student.academicLevel;
        let semesterNumber = 1;
        try {
          const lecSnap = await getDoc(doc(db, 'lectures', String(lecId)));
          if (lecSnap.exists()) {
            const ld = lecSnap.data();
            topicTitle = String(ld.topicTitle || topicTitle);
            academicLevel = normalizeAcademicLevel(
              String(ld.academicLevel || academicLevel)
            );
            semesterNumber = Number(ld.semesterNumber) === 2 ? 2 : 1;
          }
        } catch {
          // fallback metadata
        }
        return {
          lectureId: lecId,
          status: String(p.status || 'in_progress'),
          positionSeconds: Number(p.positionSeconds || 0),
          topicTitle,
          academicLevel,
          semesterNumber,
        };
      })
    );

    return { student, payments, progress };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${studentUid}`);
  }
}

export async function grantStudentCourseAccessInFirestore(
  student: UserProfile,
  courseId: number
): Promise<void> {
  const courseSnap = await getDoc(doc(db, 'courses', String(courseId)));
  if (!courseSnap.exists()) {
    throw new Error('Selected course not found.');
  }
  const course = mapCourseDoc(courseSnap.data());
  const accessId = `${student.uid}__${courseId}`;
  const reference = `ADMIN-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;
  const paymentId = generateNumericId();
  const notifId = generateNumericId();

  const batch = writeBatch(db);
  batch.set(doc(db, 'payments', reference), {
    id: paymentId,
    userUid: student.uid,
    userId: student.id,
    studentName: student.fullName.slice(0, 160),
    studentEmail: student.email.slice(0, 254),
    sessionId: course.sessionId,
    courseId: course.id,
    courseDocId: String(course.id),
    courseCode: course.courseCode.slice(0, 32),
    courseTitle: course.title.slice(0, 200),
    academicLevel: course.academicLevel,
    semesterNumber: course.semesterNumber,
    amountNgn: 0,
    reference,
    provider: 'Admin Grant',
    status: 'verified',
    noRefundAcceptedAt: serverTimestamp(),
    paidAt: serverTimestamp(),
    createdAt: serverTimestamp(),
  });

  batch.set(doc(db, 'course_access', accessId), {
    userUid: student.uid,
    userId: student.id,
    courseId: course.id,
    courseDocId: String(course.id),
    sessionId: course.sessionId,
    paymentReference: reference,
    grantedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', String(notifId)), {
    id: notifId,
    userUid: student.uid,
    userId: student.id,
    title: `Admin Course Unlock: ${course.courseCode}`,
    message: `An administrator granted you full access to ${course.courseCode} — ${course.title} (${course.academicLevel}).`,
    type: 'course_active',
    ctaLabel: 'Open Course',
    targetLevel: course.academicLevel,
    isRead: false,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `course_access/${accessId}`);
  }
}

export async function deleteAdminStudentInFirestore(
  studentUid: string
): Promise<void> {
  try {
    const [paySnap, accSnap, progSnap, notifSnap, chatSnap] = await Promise.all([
      getDocs(
        query(collection(db, 'payments'), where('userUid', '==', studentUid), limit(300))
      ),
      getDocs(
        query(collection(db, 'course_access'), where('userUid', '==', studentUid), limit(300))
      ),
      getDocs(
        query(collection(db, 'lecture_progress'), where('userUid', '==', studentUid), limit(300))
      ),
      getDocs(
        query(collection(db, 'notifications'), where('userUid', '==', studentUid), limit(300))
      ),
      getDocs(
        query(collection(db, 'ai_chat_messages'), where('userUid', '==', studentUid), limit(300))
      ),
    ]);

    const refsToDelete = [
      ...paySnap.docs.map((d) => d.ref),
      ...accSnap.docs.map((d) => d.ref),
      ...progSnap.docs.map((d) => d.ref),
      ...notifSnap.docs.map((d) => d.ref),
      ...chatSnap.docs.map((d) => d.ref),
      doc(db, 'users', studentUid),
    ];

    for (let i = 0; i < refsToDelete.length; i += 400) {
      const batch = writeBatch(db);
      refsToDelete.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${studentUid}`);
  }
}

export async function getAdminPaymentsData(): Promise<{
  payments: PaymentRecord[];
  totalRevenueNgn: number;
  revenueResetAt: string | null;
}> {
  try {
    const [paymentsSnap, resetSnap, sessions] = await Promise.all([
      getDocs(query(collection(db, 'payments'), limit(500))),
      getDoc(doc(db, 'app_settings', 'revenue_reset')),
      fetchAllSessions(),
    ]);

    const revenueResetAt = resetSnap.exists()
      ? String(resetSnap.data().value || '') || null
      : null;
    const resetMs = revenueResetAt ? new Date(revenueResetAt).getTime() : 0;

    const payments = paymentsSnap.docs
      .map((d) => {
        const mapped = mapPaymentDoc(d.data());
        const sess = sessions.find((s) => s.id === mapped.sessionId);
        return {
          ...mapped,
          sessionName: sess?.name || '2026/2027',
        };
      })
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

    const totalRevenueNgn = payments
      .filter((p) => p.status === 'verified')
      .filter((p) => {
        if (!resetMs) return true;
        const paidMs = p.paidAt
          ? new Date(p.paidAt).getTime()
          : new Date(p.createdAt).getTime();
        return paidMs > resetMs;
      })
      .reduce((sum, p) => sum + p.amountNgn, 0);

    return { payments, totalRevenueNgn, revenueResetAt };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'payments');
  }
}

export async function resetAdminTotalRevenueInFirestore(): Promise<{
  totalRevenueNgn: number;
  revenueResetAt: string;
}> {
  const nowIso = new Date().toISOString();
  try {
    await setDoc(doc(db, 'app_settings', 'revenue_reset'), {
      key: 'revenue_reset',
      value: nowIso,
      updatedAt: serverTimestamp(),
    });
    return {
      totalRevenueNgn: 0,
      revenueResetAt: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'app_settings/revenue_reset');
  }
}

export async function broadcastAdminNotificationInFirestore(input: {
  targetLevel: string;
  title: string;
  message: string;
}): Promise<number> {
  try {
    const snap = await getDocs(
      input.targetLevel && input.targetLevel !== 'ALL'
        ? query(
            collection(db, 'users'),
            where('role', '==', 'student'),
            where('academicLevel', '==', input.targetLevel),
            limit(500)
          )
        : query(
            collection(db, 'users'),
            where('role', '==', 'student'),
            limit(500)
          )
    );
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach((d) => {
        const u = mapUserDoc(d.data() as RawUserDoc);
        const nId = generateNumericId();
        batch.set(doc(db, 'notifications', String(nId)), {
          id: nId,
          userUid: u.uid,
          userId: u.id,
          title: input.title.trim().slice(0, 200),
          message: input.message.trim().slice(0, 2000),
          type: 'info',
          ctaLabel: 'Open Courses',
          targetLevel: input.targetLevel === 'ALL' ? null : input.targetLevel,
          isRead: false,
          createdAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
    return docs.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'notifications');
  }
}

// ==================== TEXTBOOKS & AI STUDY TUTOR ====================

function mapTextbookDoc(data: Record<string, unknown>): TextbookImageItem {
  const extractedText = String(data.extractedText || '');
  return {
    id: Number(data.id),
    sessionId: typeof data.sessionId === 'number' ? data.sessionId : null,
    courseId: typeof data.courseId === 'number' ? data.courseId : null,
    academicLevel: String(data.academicLevel || 'All Levels'),
    semesterNumber: Number(data.semesterNumber || 0),
    bookTitle: String(data.bookTitle || ''),
    courseCode: String(data.courseCode || 'PAD'),
    pageOrder: Number(data.pageOrder || 1),
    pageLabel: String(data.pageLabel || 'Page 1'),
    fileName: String(data.fileName || ''),
    mimeType: String(data.mimeType || 'image/jpeg'),
    fileSizeBytes: Number(data.fileSizeBytes || 0),
    indexed: extractedText.trim().length > 0,
    extractedPreview: extractedText.slice(0, 240),
    imageMissing: false,
    createdAt: toIsoString(data.createdAt),
  };
}

export async function getAdminTextbooksFromFirestore(): Promise<
  TextbookImageItem[]
> {
  try {
    const snap = await getDocs(
      query(collection(db, 'textbook_images'), limit(500))
    );
    return snap.docs
      .map((d) => mapTextbookDoc(d.data()))
      .sort(
        (a, b) =>
          a.bookTitle.localeCompare(b.bookTitle) || a.pageOrder - b.pageOrder
      );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'textbook_images');
  }
}

export async function createTextbookPageInFirestore(input: {
  sessionId: number | null;
  courseId: number | null;
  academicLevel: string;
  semesterNumber: number;
  bookTitle: string;
  courseCode: string;
  pageOrder: number;
  pageLabel: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  extractedText?: string;
}): Promise<TextbookImageItem> {
  const id = generateNumericId();
  const allowedLevel =
    input.academicLevel === '100 Level' ||
    input.academicLevel === '200 Level' ||
    input.academicLevel === '300 Level' ||
    input.academicLevel === '400 Level'
      ? input.academicLevel
      : 'All Levels';
  const payload = {
    id,
    sessionId: input.sessionId || null,
    courseId: input.courseId || null,
    academicLevel: allowedLevel,
    semesterNumber:
      input.semesterNumber === 1 || input.semesterNumber === 2
        ? input.semesterNumber
        : 0,
    bookTitle: input.bookTitle.trim().slice(0, 240),
    courseCode: (input.courseCode.trim() || 'PAD').slice(0, 32),
    pageOrder: Math.max(1, Math.floor(input.pageOrder || 1)),
    pageLabel: (input.pageLabel.trim() || `Page ${input.pageOrder}`).slice(
      0,
      80
    ),
    fileName: input.fileName.slice(0, 180),
    mimeType: input.mimeType.slice(0, 80),
    fileSizeBytes: Math.max(0, Math.floor(input.fileSizeBytes || 0)),
    extractedText: (input.extractedText || '').slice(0, 29500),
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'textbook_images', String(id)), payload);
    const snap = await getDoc(doc(db, 'textbook_images', String(id)));
    return mapTextbookDoc(snap.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `textbook_images/${id}`);
  }
}

export async function updateTextbookExtractedTextInFirestore(
  id: number,
  extractedText: string
): Promise<void> {
  try {
    await updateDoc(doc(db, 'textbook_images', String(id)), {
      extractedText: extractedText.slice(0, 29500),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `textbook_images/${id}`);
  }
}

export async function deleteTextbookPageInFirestore(id: number): Promise<void> {
  const ref = doc(db, 'textbook_images', String(id));
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await deleteMediaChunksFromFirestore(snap.data().fileName);
    }
    await deleteDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `textbook_images/${id}`);
  }
}

export async function deleteTextbookBookInFirestore(
  bookTitle: string
): Promise<void> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'textbook_images'),
        where('bookTitle', '==', bookTitle),
        limit(500)
      )
    );
    for (const d of snap.docs) {
      await deleteMediaChunksFromFirestore(d.data().fileName);
    }
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'textbook_images');
  }
}

export async function getAiTutorContextFromFirestore(
  user: UserProfile
): Promise<AiTutorContextPayload> {
  try {
    const [booksSnap, chatSnap] = await Promise.all([
      getDocs(query(collection(db, 'textbook_images'), limit(300))),
      getDocs(
        query(
          collection(db, 'ai_chat_messages'),
          where('userUid', '==', user.uid),
          limit(100)
        )
      ),
    ]);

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
    booksSnap.docs.forEach((d) => {
      const data = d.data();
      const title = String(data.bookTitle || '');
      if (!title) return;
      const cur = grouped.get(title) || {
        bookTitle: title,
        courseCode: String(data.courseCode || 'PAD'),
        academicLevel: String(data.academicLevel || 'All Levels'),
        semesterNumber: Number(data.semesterNumber || 0),
        pageCount: 0,
      };
      cur.pageCount += 1;
      grouped.set(title, cur);
    });

    const messages: AiChatMessageItem[] = chatSnap.docs
      .map((d) => {
        const m = d.data();
        return {
          id: Number(m.id),
          role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
          content: String(m.content || ''),
          citations: Array.isArray(m.citations)
            ? (m.citations as AiTextbookCitation[])
            : [],
          webSources: Array.isArray(m.webSources)
            ? (m.webSources as AiWebSource[])
            : [],
          refused: Boolean(m.refused),
          createdAt: toIsoString(m.createdAt),
        };
      })
      .sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
          a.id - b.id
      );

    return {
      textbooks: Array.from(grouped.values()),
      totalPages: booksSnap.size,
      messages,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'ai_chat_messages');
  }
}

export async function gatherAiTutorPromptContextFromFirestore(
  user: UserProfile,
  params: {
    scopeLevel?: string;
    scopeSemester?: number;
    scopeSessionId?: number;
    scopeCourseId?: number;
  }
): Promise<{
  coursesSummary: string;
  lectureExcerpts: Array<{
    id: number;
    courseCode: string;
    topicTitle: string;
    academicLevel: string;
    text: string;
  }>;
  textbookExcerpts: Array<{
    id: number;
    bookTitle: string;
    courseCode: string;
    pageLabel: string;
    academicLevel: string;
    text: string;
  }>;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}> {
  const targetLevel =
    params.scopeLevel &&
    ['100 Level', '200 Level', '300 Level', '400 Level'].includes(
      params.scopeLevel
    )
      ? params.scopeLevel
      : user.academicLevel === 'Graduated'
        ? '400 Level'
        : user.academicLevel;

  const [coursesSnap, lecturesSnap, booksSnap, chatSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'courses'),
        where('academicLevel', '==', targetLevel),
        limit(60)
      )
    ),
    getDocs(
      query(
        collection(db, 'lectures'),
        where('academicLevel', '==', targetLevel),
        limit(120)
      )
    ),
    getDocs(query(collection(db, 'textbook_images'), limit(200))),
    getDocs(
      query(
        collection(db, 'ai_chat_messages'),
        where('userUid', '==', user.uid),
        limit(40)
      )
    ),
  ]);

  const coursesSummary = coursesSnap.docs
    .map((d) => {
      const c = d.data();
      return `- ${c.courseCode}: ${c.title} (${c.academicLevel}, Sem ${c.semesterNumber})`;
    })
    .slice(0, 20)
    .join('\n');

  const lectureExcerpts = lecturesSnap.docs
    .map((d) => {
      const l = d.data();
      const body = String(l.transcriptText || l.description || '').trim();
      return {
        id: Number(l.id),
        courseCode: String(l.courseCode || 'PAD'),
        topicTitle: String(l.topicTitle || ''),
        academicLevel: String(l.academicLevel || targetLevel),
        text: body.slice(0, 1200),
        matchesCourse: params.scopeCourseId
          ? Number(l.courseId) === params.scopeCourseId
          : true,
      };
    })
    .filter((l) => l.text.length > 0)
    .sort((a, b) => Number(b.matchesCourse) - Number(a.matchesCourse))
    .slice(0, 12)
    .map(({ matchesCourse: _m, ...rest }) => rest);

  const textbookExcerpts = booksSnap.docs
    .map((d) => {
      const b = d.data();
      return {
        id: Number(b.id),
        bookTitle: String(b.bookTitle || ''),
        courseCode: String(b.courseCode || 'PAD'),
        pageLabel: String(b.pageLabel || 'Page 1'),
        academicLevel: String(b.academicLevel || 'All Levels'),
        text: String(b.extractedText || '').slice(0, 1200),
        priority:
          (params.scopeCourseId && Number(b.courseId) === params.scopeCourseId
            ? 2
            : 0) + (b.academicLevel === targetLevel ? 1 : 0),
      };
    })
    .filter((b) => b.text.length > 0)
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 12)
    .map(({ priority: _p, ...rest }) => rest);

  const history = chatSnap.docs
    .map((d) => ({
      id: Number(d.data().id || 0),
      role:
        d.data().role === 'assistant'
          ? ('assistant' as const)
          : ('user' as const),
      content: String(d.data().content || ''),
      createdAt: toIsoString(d.data().createdAt),
    }))
    .sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    )
    .slice(-12)
    .map(({ role, content }) => ({ role, content }));

  return { coursesSummary, lectureExcerpts, textbookExcerpts, history };
}

export async function saveAiChatTurnToFirestore(
  user: UserProfile,
  params: {
    userContent: string;
    assistantContent: string;
    scopeLevel?: string | null;
    scopeSemester?: number | null;
    citations?: AiTextbookCitation[];
    webSources?: AiWebSource[];
    refused?: boolean;
  }
): Promise<{
  userMessage: AiChatMessageItem;
  assistantMessage: AiChatMessageItem;
}> {
  const userMsgId = generateNumericId();
  const assistantMsgId = generateNumericId();

  const validScopeSem =
    params.scopeSemester === 1 || params.scopeSemester === 2
      ? params.scopeSemester
      : null;
  const safeCitations = (params.citations || []).slice(0, 10);
  const safeWebSources = (params.webSources || []).slice(0, 10);

  const batch = writeBatch(db);
  batch.set(doc(db, 'ai_chat_messages', String(userMsgId)), {
    id: userMsgId,
    userUid: user.uid,
    userId: user.id,
    role: 'user',
    content: params.userContent.slice(0, 11900),
    scopeLevel: params.scopeLevel ? String(params.scopeLevel).slice(0, 40) : null,
    scopeSemester: validScopeSem,
    citations: [],
    webSources: [],
    refused: false,
    createdAt: serverTimestamp(),
  });

  batch.set(doc(db, 'ai_chat_messages', String(assistantMsgId)), {
    id: assistantMsgId,
    userUid: user.uid,
    userId: user.id,
    role: 'assistant',
    content: params.assistantContent.slice(0, 11900),
    scopeLevel: params.scopeLevel ? String(params.scopeLevel).slice(0, 40) : null,
    scopeSemester: validScopeSem,
    citations: safeCitations,
    webSources: safeWebSources,
    refused: Boolean(params.refused),
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    const nowIso = new Date().toISOString();
    return {
      userMessage: {
        id: userMsgId,
        role: 'user',
        content: params.userContent,
        citations: [],
        webSources: [],
        refused: false,
        createdAt: nowIso,
      },
      assistantMessage: {
        id: assistantMsgId,
        role: 'assistant',
        content: params.assistantContent,
        citations: safeCitations,
        webSources: safeWebSources,
        refused: Boolean(params.refused),
        createdAt: nowIso,
      },
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'ai_chat_messages');
  }
}

export async function clearAiChatHistoryInFirestore(uid: string): Promise<void> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'ai_chat_messages'),
        where('userUid', '==', uid),
        limit(300)
      )
    );
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'ai_chat_messages');
  }
}
