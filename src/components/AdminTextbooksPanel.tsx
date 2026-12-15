import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Eye,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiFetch, fetchProtectedBlob, uploadMediaInChunks } from '../lib/api';
import { formatBytes } from '../lib/offlineAudioVault';
import type { CourseRow, TextbookImageItem } from '../types';

const LEVELS = ['All Levels', '100 Level', '200 Level', '300 Level', '400 Level'] as const;
const MAX_BUNDLE_FILES = 5;
const MAX_BUNDLE_BYTES = 520_000;
const VISIBLE_PAGES_STEP = 60;

interface AdminTextbooksPanelProps {
  selectedSessionId: number;
  selectedLevel: string;
  selectedSemester?: 1 | 2;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
}

async function drawImageToJpegFile(
  sourceBlob: Blob,
  fileName: string
): Promise<File | null> {
  if (typeof document === 'undefined') return null;

  let sourceWidth = 0;
  let sourceHeight = 0;
  let bitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;
  let imgEl: HTMLImageElement | null = null;

  try {
    if (typeof createImageBitmap !== 'undefined') {
      try {
        bitmap = await createImageBitmap(sourceBlob);
        sourceWidth = bitmap.width;
        sourceHeight = bitmap.height;
      } catch {
        bitmap = null;
      }
    }

    if (!bitmap) {
      objectUrl = URL.createObjectURL(sourceBlob);
      imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('decode-failed'));
        img.src = objectUrl!;
      });
      sourceWidth = imgEl.naturalWidth || imgEl.width;
      sourceHeight = imgEl.naturalHeight || imgEl.height;
    }

    if (!sourceWidth || !sourceHeight) return null;

    const maxEdge = 1450;
    const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
    const targetW = Math.max(1, Math.round(sourceWidth * scale));
    const targetH = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);

    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, targetW, targetH);
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((out) => resolve(out), 'image/jpeg', 0.82)
    );
    if (!blob || blob.size === 0) return null;

    const baseName = fileName.replace(/\.[^.]+$/, '') || 'page';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return null;
  } finally {
    bitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function readFileViaFileReader(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('invalid-buffer'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('read-failed'));
    reader.readAsArrayBuffer(file);
  });
}

async function snapshotFileToDetachedEntry(
  file: File
): Promise<{ blob: Blob; name: string; type: string } | { error: string }> {
  if (file.size <= 0) {
    return { error: `"${file.name}" is empty (0 bytes).` };
  }

  const detachedType = file.type || 'application/octet-stream';

  try {
    const buf = await file.arrayBuffer();
    return {
      blob: new Blob([buf], { type: detachedType }),
      name: file.name,
      type: detachedType,
    };
  } catch {
    // Retry via FileReader
  }

  await new Promise((r) => setTimeout(r, 80));
  try {
    const buf = await readFileViaFileReader(file);
    return {
      blob: new Blob([buf], { type: detachedType }),
      name: file.name,
      type: detachedType,
    };
  } catch {
    // Attempt direct canvas decode
  }

  const directConverted = await drawImageToJpegFile(file, file.name);
  if (directConverted && directConverted.size > 0) {
    return {
      blob: directConverted,
      name: directConverted.name,
      type: 'image/jpeg',
    };
  }

  return {
    error: `"${file.name}" could not be read from device storage. Save the photo to your device's local Downloads/Gallery folder and select it again.`,
  };
}

async function compressDetachedEntry(entry: {
  blob: Blob;
  name: string;
  type: string;
}): Promise<File> {
  if (entry.blob.size > 300_000 && entry.type !== 'image/gif') {
    const converted = await drawImageToJpegFile(entry.blob, entry.name);
    if (converted && converted.size < entry.blob.size * 0.95) {
      return converted;
    }
  }
  return new File([entry.blob], entry.name, { type: entry.type });
}

const ProtectedTextbookImage: React.FC<{
  textbookId: number;
  alt: string;
  className?: string;
}> = ({ textbookId, alt, className = '' }) => {
  const [srcUrl, setSrcUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);

    fetchProtectedBlob(`/api/ai/textbooks/${textbookId}/image`)
      .then(({ blob }) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrcUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [textbookId]);

  if (failed || !srcUrl) {
    return (
      <div
        className={`d-flex flex-column align-items-center justify-content-center bg-[#F3ECE4] dark:bg-[#261912] text-[#8C6B53] dark:text-[#C9B29F] ${className}`}
      >
        <ImageIcon className="h-5 w-5" />
      </div>
    );
  }

  return (
    <img
      src={srcUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      className={className}
      onError={() => setFailed(true)}
    />
  );
};

export const AdminTextbooksPanel: React.FC<AdminTextbooksPanelProps> = ({
  selectedSessionId,
  selectedLevel,
  selectedSemester = 0,
  onNotify,
  onError,
}) => {
  const [items, setItems] = useState<TextbookImageItem[]>([]);
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [bookTitle, setBookTitle] = useState('');
  const [selectedCourseId, setSelectedCourseId] = useState<string>('');
  const [courseCode, setCourseCode] = useState('PAD 101');
  const [targetLevel, setTargetLevel] = useState<string>(
    LEVELS.includes(selectedLevel as (typeof LEVELS)[number])
      ? selectedLevel
      : 'All Levels'
  );
  const [targetSemester] = useState<number>(selectedSemester || 0);
  const [startPage, setStartPage] = useState('1');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [preparingProgress, setPreparingProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  const [filterLevel, setFilterLevel] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [reindexingId, setReindexingId] = useState<number | null>(null);
  const [previewItem, setPreviewItem] = useState<TextbookImageItem | null>(null);
  const [confirmDeleteBook, setConfirmDeleteBook] = useState<string | null>(null);
  const [expandedLimits, setExpandedLimits] = useState<Record<string, number>>({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectionVersionRef = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadTextbooks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ textbooks: TextbookImageItem[] }>(
        '/api/admin/textbooks'
      );
      setItems(res.textbooks);
    } catch (err) {
      onErrorRef.current(
        err instanceof Error ? err.message : 'Unable to load textbook images.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTextbooks();
  }, [loadTextbooks]);

  useEffect(() => {
    if (!selectedSessionId) return;
    apiFetch<{ courses: CourseRow[] }>(
      `/api/admin/courses?sessionId=${selectedSessionId}`
    )
      .then((res) => {
        setCourses(res.courses);
      })
      .catch(() => {
        // optional helper list
      });
  }, [selectedSessionId]);

  const handleFileSelectionChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const rawFiles = Array.from(e.target.files || []);
    const version = ++selectionVersionRef.current;
    onError(null);

    if (rawFiles.length === 0) {
      setSelectedFiles([]);
      setPreparingProgress(null);
      return;
    }

    const sortedRaw = [...rawFiles].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );

    setSelectedFiles([]);
    setPreparingProgress({ done: 0, total: sortedRaw.length });

    let firstReadError: string | null = null;
    let failedReads = 0;

    const totalRawBytes = sortedRaw.reduce((sum, f) => sum + Math.max(0, f.size), 0);
    const results: Array<File | null> = new Array(sortedRaw.length).fill(null);

    if (sortedRaw.length <= 40 && totalRawBytes <= 80 * 1024 * 1024) {
      const detachedEntries: Array<{ blob: Blob; name: string; type: string } | null> =
        new Array(sortedRaw.length).fill(null);

      for (let start = 0; start < sortedRaw.length; start += 10) {
        if (selectionVersionRef.current !== version) return;
        const batch = sortedRaw.slice(start, start + 10);
        const snapResults = await Promise.all(batch.map((f) => snapshotFileToDetachedEntry(f)));
        snapResults.forEach((res, offset) => {
          const idx = start + offset;
          if ('blob' in res) {
            detachedEntries[idx] = res;
          } else {
            failedReads += 1;
            if (!firstReadError) firstReadError = res.error;
          }
        });
      }

      if (selectionVersionRef.current !== version) return;

      let nextIdx = 0;
      let completed = 0;
      const workerCount = Math.min(6, sortedRaw.length);
      const runCompressWorker = async () => {
        while (true) {
          if (selectionVersionRef.current !== version) return;
          const idx = nextIdx++;
          if (idx >= sortedRaw.length) return;
          const entry = detachedEntries[idx];
          if (entry) {
            results[idx] = await compressDetachedEntry(entry);
            detachedEntries[idx] = null;
          }
          if (selectionVersionRef.current !== version) return;
          completed += 1;
          setPreparingProgress({ done: completed, total: sortedRaw.length });
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => runCompressWorker()));
    } else {
      let nextIdx = 0;
      let completed = 0;
      const workerCount = Math.min(8, sortedRaw.length);
      const runPipelineWorker = async () => {
        while (true) {
          if (selectionVersionRef.current !== version) return;
          const idx = nextIdx++;
          if (idx >= sortedRaw.length) return;
          const snap = await snapshotFileToDetachedEntry(sortedRaw[idx]);
          if (selectionVersionRef.current !== version) return;
          if ('blob' in snap) {
            results[idx] = await compressDetachedEntry(snap);
          } else {
            failedReads += 1;
            if (!firstReadError) firstReadError = snap.error;
          }
          if (selectionVersionRef.current !== version) return;
          completed += 1;
          setPreparingProgress({ done: completed, total: sortedRaw.length });
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => runPipelineWorker()));
    }

    if (selectionVersionRef.current !== version) return;

    const readyFiles = results.filter((f): f is File => Boolean(f));
    setSelectedFiles(readyFiles);
    setPreparingProgress(null);

    if (readyFiles.length === 0) {
      onError(
        firstReadError ||
          'Selected images could not be read from device storage. Save the photos locally on your device and select them again.'
      );
    } else if (failedReads > 0) {
      onError(
        `${failedReads} image(s) could not be read from device storage and were skipped (${firstReadError || 'storage access expired'}).`
      );
    }
  };

  const handleUploadTextbooks = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploading || preparingProgress) return;
    onError(null);

    const cleanTitle = bookTitle.trim();
    if (!cleanTitle) {
      onError('Please enter the textbook title.');
      return;
    }
    if (selectedFiles.length === 0) {
      onError('Please select one or more textbook page images.');
      return;
    }

    const sortedFiles = [...selectedFiles].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );

    const startingOrder = Math.max(1, Math.floor(Number(startPage) || 1));
    const total = sortedFiles.length;
    const cleanCourse = courseCode.trim() || 'PAD';

    setUploading(true);
    setUploadProgress({ done: 0, total });
    setUploadStatus(`Preparing ${total} textbook page${total === 1 ? '' : 's'}...`);

    let processedCount = 0;
    let savedCount = 0;
    let skippedCount = 0;
    let firstFailureMessage: string | null = null;

    type PreparedEntry = {
      file: File;
      pageOrder: number;
      pageLabel: string;
    };

    const uploadBundle = async (bundle: PreparedEntry[]) => {
      const res = await apiFetch<{
        createdCount: number;
        skippedCount: number;
        rejectedFiles?: string[];
      }>('/api/admin/textbooks/upload-bundle', {
        method: 'POST',
        retryOnTransient: true,
        maxRetries: 3,
        timeoutMs: 45_000,
        buildBody: () => {
          const fd = new FormData();
          if (selectedSessionId) {
            fd.append('sessionId', String(selectedSessionId));
          }
          if (selectedCourseId) {
            fd.append('courseId', selectedCourseId);
          }
          fd.append('academicLevel', targetLevel);
          fd.append('semesterNumber', String(targetSemester));
          fd.append('bookTitle', cleanTitle);
          fd.append('courseCode', cleanCourse);
          fd.append(
            'pageOrders',
            JSON.stringify(bundle.map((b) => b.pageOrder))
          );
          fd.append(
            'pageLabels',
            JSON.stringify(bundle.map((b) => b.pageLabel))
          );
          for (const entry of bundle) {
            fd.append('images', entry.file, entry.file.name);
          }
          return fd;
        },
      });
      savedCount += res.createdCount;
      skippedCount += res.skippedCount;
      if (res.rejectedFiles && res.rejectedFiles.length > 0 && !firstFailureMessage) {
        firstFailureMessage = `Unsupported image format: ${res.rejectedFiles[0]}`;
      }
    };

    const uploadSingleChunked = async (entry: PreparedEntry) => {
      const uploaded = await uploadMediaInChunks(entry.file, 'image');
      await apiFetch('/api/admin/textbooks', {
        method: 'POST',
        retryOnTransient: true,
        maxRetries: 2,
        body: JSON.stringify({
          sessionId: selectedSessionId || undefined,
          courseId: selectedCourseId ? Number(selectedCourseId) : undefined,
          academicLevel: targetLevel,
          semesterNumber: targetSemester,
          bookTitle: cleanTitle,
          courseCode: cleanCourse,
          pageOrder: entry.pageOrder,
          pageLabel: entry.pageLabel,
          uploadedFileName: uploaded.fileName,
        }),
      });
      savedCount += 1;
    };

    try {
      const bundleQueue: PreparedEntry[] = [];
      let bundleBytes = 0;

      const flushBundle = async () => {
        if (bundleQueue.length === 0) return;
        const batch = bundleQueue.splice(0, bundleQueue.length);
        bundleBytes = 0;
        try {
          await uploadBundle(batch);
        } catch (bundleErr) {
          const errMsg =
            bundleErr instanceof Error ? bundleErr.message : 'Upload failed.';
          if (/401|403|session/i.test(errMsg)) {
            throw bundleErr;
          }
          for (const entry of batch) {
            try {
              await uploadSingleChunked(entry);
            } catch (singleErr) {
              skippedCount += 1;
              if (!firstFailureMessage) {
                firstFailureMessage =
                  singleErr instanceof Error ? singleErr.message : errMsg;
              }
            }
          }
        }
      };

      for (let i = 0; i < sortedFiles.length; i++) {
        const preparedFile = sortedFiles[i];
        const pageOrder = startingOrder + i;

        const entry: PreparedEntry = {
          file: preparedFile,
          pageOrder,
          pageLabel: `Page ${pageOrder}`,
        };

        if (entry.file.size > MAX_BUNDLE_BYTES) {
          setUploadStatus(
            `Uploading page ${processedCount + 1} / ${total}...`
          );
          await flushBundle();
          try {
            await uploadSingleChunked(entry);
          } catch (singleErr) {
            skippedCount += 1;
            if (!firstFailureMessage) {
              firstFailureMessage =
                singleErr instanceof Error ? singleErr.message : 'Upload failed.';
            }
          }
        } else {
          if (
            bundleQueue.length >= MAX_BUNDLE_FILES ||
            (bundleQueue.length > 0 && bundleBytes + entry.file.size > MAX_BUNDLE_BYTES)
          ) {
            setUploadStatus(
              `Uploading ${savedCount} / ${total} textbook page${total === 1 ? '' : 's'}...`
            );
            await flushBundle();
          }
          bundleQueue.push(entry);
          bundleBytes += entry.file.size;
        }

        processedCount += 1;
        setUploadProgress({ done: processedCount, total });
        setUploadStatus(
          `Uploading ${savedCount} / ${total} textbook page${total === 1 ? '' : 's'}...`
        );
      }

      setUploadStatus('Finishing textbook save...');
      await flushBundle();

      if (savedCount === 0) {
        onError(
          firstFailureMessage ||
            'Unable to upload textbook images. Please check your network connection and file formats.'
        );
        return;
      }

      setSelectedFiles([]);
      setStartPage(String(startingOrder + savedCount));
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadTextbooks();

      const skippedNote =
        skippedCount > 0
          ? ` (${skippedCount} file(s) skipped${firstFailureMessage ? `: ${firstFailureMessage}` : ''})`
          : '';
      onNotify(
        `${savedCount} textbook page${savedCount === 1 ? '' : 's'} uploaded for "${cleanTitle}". AI background indexing is active.${skippedNote}`
      );
    } catch (err) {
      const rawErr =
        err instanceof Error
          ? err.message
          : firstFailureMessage || 'Unable to finish uploading textbook images.';
      onError(
        /permission|could not be read|NotReadableError/i.test(rawErr)
          ? 'One or more selected photos lost device storage access before upload finished. Please re-select the images from your local Downloads/Gallery folder.'
          : rawErr
      );
      if (savedCount > 0) {
        await loadTextbooks();
      }
    } finally {
      setUploading(false);
      setUploadStatus('');
      setUploadProgress(null);
    }
  };

  const handleDeletePage = async (id: number) => {
    onError(null);
    try {
      await apiFetch(`/api/admin/textbooks/${id}`, { method: 'DELETE' });
      if (previewItem?.id === id) setPreviewItem(null);
      await loadTextbooks();
      onNotify('Textbook page removed.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to delete textbook page.');
    }
  };

  const handleDeleteBook = async (title: string) => {
    onError(null);
    try {
      const params = new URLSearchParams({ bookTitle: title });
      await apiFetch(`/api/admin/textbooks/book?${params.toString()}`, {
        method: 'DELETE',
      });
      setConfirmDeleteBook(null);
      await loadTextbooks();
      onNotify(`Removed all pages for "${title}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to delete textbook.');
    }
  };

  const handleReindex = async (id: number) => {
    setReindexingId(id);
    onError(null);
    try {
      await apiFetch(`/api/admin/textbooks/${id}/reindex`, { method: 'POST' });
      await loadTextbooks();
      onNotify('Textbook page indexed successfully.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to index page.');
    } finally {
      setReindexingId(null);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filterLevel !== 'ALL' && item.academicLevel !== filterLevel) return false;
      if (!q) return true;
      return (
        item.bookTitle.toLowerCase().includes(q) ||
        item.courseCode.toLowerCase().includes(q) ||
        item.pageLabel.toLowerCase().includes(q) ||
        item.extractedPreview.toLowerCase().includes(q)
      );
    });
  }, [items, filterLevel, searchQuery]);

  const groupedBooks = useMemo(() => {
    const map = new Map<string, TextbookImageItem[]>();
    for (const item of filteredItems) {
      const list = map.get(item.bookTitle) || [];
      list.push(item);
      map.set(item.bookTitle, list);
    }
    return Array.from(map.entries());
  }, [filteredItems]);

  const uploadPercent =
    uploadProgress && uploadProgress.total > 0
      ? Math.round((uploadProgress.done / uploadProgress.total) * 100)
      : 0;

  return (
    <div className="row g-4">
      {/* Left Form: Fast Bulk Upload for Full Textbooks */}
      <div className="col-12 col-lg-5">
        <form
          onSubmit={handleUploadTextbooks}
          className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-4 space-y-3"
        >
          <div>
            <h2 className="h5 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-1">
              Upload Textbook Images
            </h2>
            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
              Select hundreds or 500+ textbook page images at once. Images are
              automatically optimized and linked to your courses for the AI Study Assistant.
            </p>
          </div>

          <div>
            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
              Textbook Title
            </label>
            <input
              type="text"
              required
              value={bookTitle}
              onChange={(e) => setBookTitle(e.target.value)}
              placeholder="e.g. PAD 101 Elements of Public Administration"
              className="form-control form-control-sm"
            />
          </div>

          {courses.length > 0 && (
            <div>
              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                Link to Course (Optional)
              </label>
              <select
                value={selectedCourseId}
                onChange={(e) => {
                  const idVal = e.target.value;
                  setSelectedCourseId(idVal);
                  const found = courses.find((c) => String(c.id) === idVal);
                  if (found) {
                    setCourseCode(found.courseCode);
                    setTargetLevel(found.academicLevel);
                  }
                }}
                className="form-select form-select-sm"
              >
                <option value="">Manual Course Code / All Courses</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.academicLevel} · {c.courseCode} — {c.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="row g-2">
            <div className="col-6">
              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                Course Code
              </label>
              <input
                type="text"
                required
                value={courseCode}
                onChange={(e) => setCourseCode(e.target.value)}
                placeholder="PAD 101"
                className="form-control form-control-sm"
              />
            </div>
            <div className="col-6">
              <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
                Starting Page #
              </label>
              <input
                type="number"
                min={1}
                required
                value={startPage}
                onChange={(e) => setStartPage(e.target.value)}
                className="form-control form-control-sm font-mono-tabular"
              />
            </div>
          </div>

          <div>
            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
              Target Level
            </label>
            <select
              value={targetLevel}
              onChange={(e) => setTargetLevel(e.target.value)}
              className="form-select form-select-sm"
            >
              {LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="form-label text-xs fw-semibold text-[#2B1810] dark:text-[#F5ECE3] mb-1">
              Textbook Page Images (500+ Pages Supported)
            </label>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              disabled={uploading}
              accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.heic,.heif,.avif,.bmp"
              onChange={(e) => {
                void handleFileSelectionChange(e);
              }}
              className="form-control form-control-sm"
            />
            {preparingProgress && (
              <p className="mt-1.5 text-[11px] font-mono-tabular text-[#8B5A2B] dark:text-[#D4A373] mb-0">
                Preparing images in memory ({preparingProgress.done} / {preparingProgress.total})...
              </p>
            )}
            {!preparingProgress && selectedFiles.length > 0 && (
              <p className="mt-1.5 text-[11px] font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                {selectedFiles.length} image{selectedFiles.length === 1 ? '' : 's'} ready ·{' '}
                {formatBytes(
                  selectedFiles.reduce((sum, f) => sum + f.size, 0)
                )}
              </p>
            )}
          </div>

          {uploading && uploadProgress && (
            <div className="space-y-1.5 rounded-3 bg-[#FAF7F3] dark:bg-[#261912] p-2.5 border border-[#E6D9CC] dark:border-[#3D281D]">
              <div className="d-flex justify-content-between align-items-center text-[11px] font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F]">
                <span>{uploadStatus || 'Uploading...'}</span>
                <span className="fw-bold">{uploadPercent}%</span>
              </div>
              <div className="progress" style={{ height: '6px' }}>
                <div
                  className="progress-bar bg-[#5C3A21] dark:bg-[#D4A373]"
                  role="progressbar"
                  style={{ width: `${uploadPercent}%` }}
                  aria-valuenow={uploadPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={uploading || Boolean(preparingProgress)}
            className="btn btn-primary w-100 d-inline-flex align-items-center justify-content-center gap-2 py-2 text-sm min-h-[44px]"
          >
            <Plus className="h-4 w-4" />
            {preparingProgress
              ? `Preparing ${preparingProgress.done}/${preparingProgress.total}...`
              : uploading
                ? uploadStatus || 'Uploading...'
                : 'Upload Textbook Pages'}
          </button>
        </form>
      </div>

      {/* Right Library: Uploaded Textbook Pages */}
      <div className="col-12 col-lg-7 space-y-3">
        <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-3.5">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div>
              <h3 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
                AI Textbook Library
              </h3>
              <p className="text-[11px] font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F] mb-0 mt-0.5">
                {items.length} uploaded page{items.length === 1 ? '' : 's'} ·{' '}
                {items.filter((i) => i.indexed).length} text-indexed
              </p>
            </div>

            <div className="d-flex flex-wrap align-items-center gap-2">
              <div className="position-relative">
                <Search className="position-absolute top-50 start-0 translate-middle-y ms-2.5 h-3.5 w-3.5 text-[#8C6B53] dark:text-[#C9B29F]" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search book or topic..."
                  className="form-control form-control-sm ps-4"
                  style={{ maxWidth: '185px' }}
                />
              </div>
              <select
                value={filterLevel}
                onChange={(e) => setFilterLevel(e.target.value)}
                className="form-select form-select-sm w-auto"
              >
                <option value="ALL">All Filter</option>
                {LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
            Loading textbook library...
          </div>
        ) : groupedBooks.length === 0 ? (
          <div className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] p-5 text-center space-y-2">
            <BookOpen className="mx-auto h-7 w-7 text-[#8C6B53] dark:text-[#C9B29F]" />
            <p className="text-sm fw-bold text-[#2B1810] dark:text-[#FFFFFF] mb-0">
              No textbook images uploaded yet
            </p>
            <p className="text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0">
              Upload textbook page photos on the left so the AI Study Tutor can reference your
              books during student chats.
            </p>
          </div>
        ) : (
          groupedBooks.map(([title, pages]) => {
            const visibleLimit = expandedLimits[title] ?? VISIBLE_PAGES_STEP;
            const visiblePages = pages.slice(0, visibleLimit);
            const hasMorePages = pages.length > visibleLimit;

            return (
              <div
                key={title}
                className="card bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] overflow-hidden"
              >
                <div className="card-header bg-[#FFFFFF] dark:bg-[#1C120D] border-bottom border-[#E6D9CC] dark:border-[#3D281D] px-4 py-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
                  <div className="min-w-0">
                    <h4 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] truncate mb-0">
                      {title}
                    </h4>
                    <p className="text-[11px] font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F] mb-0 mt-0.5">
                      {pages[0].courseCode} · {pages[0].academicLevel} ·{' '}
                      {pages.length} page{pages.length === 1 ? '' : 's'}
                    </p>
                  </div>

                  {confirmDeleteBook === title ? (
                    <div className="d-flex align-items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDeleteBook(title)}
                        className="btn btn-danger btn-sm text-xs px-2.5 py-1"
                      >
                        Confirm Delete Book
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteBook(null)}
                        className="btn btn-outline-secondary btn-sm text-xs px-2 py-1 border-[#D6C3B0] dark:border-[#4A3123]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteBook(title)}
                      className="btn btn-outline-danger btn-sm text-xs px-2.5 py-1 shrink-0"
                    >
                      Delete Book
                    </button>
                  )}
                </div>

                <div className="list-group list-group-flush">
                  {visiblePages.map((p) => (
                    <div
                      key={p.id}
                      className="list-group-item d-flex align-items-start justify-content-between gap-3 px-4 py-3"
                    >
                      <div className="d-flex align-items-start gap-3 min-w-0 flex-grow-1">
                        <button
                          type="button"
                          onClick={() => setPreviewItem(p)}
                          className="btn p-0 border border-[#E6D9CC] dark:border-[#3D281D] rounded-2 overflow-hidden shrink-0"
                          style={{ width: '52px', height: '66px' }}
                          title={`Preview ${p.pageLabel}`}
                        >
                          <ProtectedTextbookImage
                            textbookId={p.id}
                            alt={`${p.bookTitle} ${p.pageLabel}`}
                            className="w-100 h-100 object-cover"
                          />
                        </button>

                        <div className="min-w-0 flex-grow-1">
                          <div className="d-flex flex-wrap align-items-center gap-2 text-xs">
                            <strong className="text-[#2B1810] dark:text-[#FFFFFF]">
                              {p.pageLabel}
                            </strong>
                            <span aria-hidden="true" className="text-[#D6C3B0] dark:text-[#4A3123]">
                              ·
                            </span>
                            <span className="font-mono-tabular text-[11px] text-[#6F4E37] dark:text-[#C9B29F]">
                              {formatBytes(p.fileSizeBytes)}
                            </span>
                            <span aria-hidden="true" className="text-[#D6C3B0] dark:text-[#4A3123]">
                              ·
                            </span>
                            {p.imageMissing ? (
                              <span className="d-inline-flex align-items-center gap-1 text-[11px] fw-semibold text-[#8B5A2B] dark:text-[#D4A373]">
                                <AlertTriangle className="h-3 w-3" />
                                Image Missing
                              </span>
                            ) : p.indexed ? (
                              <span className="d-inline-flex align-items-center gap-1 text-[11px] fw-semibold text-[#5C3A21] dark:text-[#D4A373]">
                                <CheckCircle2 className="h-3 w-3" />
                                Indexed for AI
                              </span>
                            ) : (
                              <span className="d-inline-flex align-items-center gap-1 text-[11px] fw-semibold text-[#5C3A21] dark:text-[#D4A373]">
                                <CheckCircle2 className="h-3 w-3" />
                                Ready for AI
                              </span>
                            )}
                          </div>

                          {p.extractedPreview ? (
                            <p className="mt-1 text-xs text-[#6F4E37] dark:text-[#C9B29F] line-clamp-2 mb-0">
                              {p.extractedPreview}
                            </p>
                          ) : (
                            <p className="mt-1 text-xs text-[#8C6B53] dark:text-[#9E816C] mb-0">
                              Queued for background text indexing. The AI can inspect this page directly right away.
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="d-flex align-items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setPreviewItem(p)}
                          className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373]"
                          title="Preview textbook image"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={reindexingId === p.id || Boolean(p.imageMissing)}
                          onClick={() => handleReindex(p.id)}
                          className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#5C3A21] dark:hover:text-[#D4A373] disabled:opacity-40"
                          title="Extract text now"
                        >
                          <RefreshCw
                            className={`h-4 w-4 ${reindexingId === p.id ? 'animate-spin' : ''}`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePage(p.id)}
                          className="btn btn-link p-1.5 text-[#8C6B53] dark:text-[#C9B29F] hover:text-red-600 dark:hover:text-red-400"
                          title="Delete page"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {hasMorePages && (
                  <div className="px-4 py-2.5 border-top border-[#E6D9CC] dark:border-[#3D281D] text-center bg-[#FAF7F3] dark:bg-[#261912]">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedLimits((prev) => ({
                          ...prev,
                          [title]: visibleLimit + VISIBLE_PAGES_STEP,
                        }))
                      }
                      className="btn btn-outline-secondary btn-sm text-xs fw-semibold border-[#D6C3B0] dark:border-[#4A3123]"
                    >
                      Show more pages ({pages.length - visibleLimit} remaining)
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Preview Textbook Image Lightbox */}
      <AnimatePresence>
        {previewItem && (
          <motion.div
            key="textbook-preview-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setPreviewItem(null)}
            className="fixed inset-0 z-50 d-flex align-items-center justify-content-center bg-[#2B1810]/75 dark:bg-black/85 backdrop-blur-xs p-3"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.18 }}
              onClick={(e) => e.stopPropagation()}
              className="card w-100 max-w-3xl max-h-[90dvh] overflow-hidden bg-[#FFFFFF] dark:bg-[#1C120D] border-[#E6D9CC] dark:border-[#3D281D] shadow-xl d-flex flex-column"
            >
              <div className="d-flex align-items-center justify-content-between px-4 py-3 border-bottom border-[#E6D9CC] dark:border-[#3D281D]">
                <div className="min-w-0">
                  <h4 className="h6 fw-bold text-[#2B1810] dark:text-[#FFFFFF] truncate mb-0">
                    {previewItem.bookTitle} · {previewItem.pageLabel}
                  </h4>
                  <p className="text-[11px] font-mono-tabular text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                    {previewItem.courseCode} · {previewItem.academicLevel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="btn btn-link p-1 text-[#6F4E37] dark:text-[#C9B29F]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="overflow-auto p-3 text-center bg-[#FAF7F3] dark:bg-[#120B08]">
                <ProtectedTextbookImage
                  textbookId={previewItem.id}
                  alt={`${previewItem.bookTitle} ${previewItem.pageLabel}`}
                  className="mx-auto max-h-[72dvh] w-auto rounded-2 object-contain"
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
