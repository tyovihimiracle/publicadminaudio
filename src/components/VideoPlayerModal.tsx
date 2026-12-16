import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { AlertTriangle, Video, X } from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import {
  resolveLectureVideoBlob,
  saveLectureProgressToFirestore,
} from '../lib/firestoreDb';
import type { LectureItem, UserProfile } from '../types';

interface VideoPlayerModalProps {
  user?: UserProfile | null;
  lecture: LectureItem;
  onProgressUpdated?: (
    lectureId: number,
    positionSeconds: number,
    status: 'not_started' | 'in_progress' | 'completed'
  ) => void;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  user,
  lecture,
  onProgressUpdated,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSavedSecRef = useRef<number>(-1);
  const { isIOS, isAndroid } = useDevicePlatform();
  const isNativeSheet = isIOS || isAndroid;

  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);

  const persistProgress = async (
    seconds: number,
    totalDuration: number,
    forceStatus?: 'completed'
  ) => {
    const rounded = Math.max(0, Math.floor(seconds));
    const computedStatus: 'not_started' | 'in_progress' | 'completed' =
      forceStatus === 'completed' ||
      (totalDuration > 0 && rounded >= Math.max(1, totalDuration - 2))
        ? 'completed'
        : rounded > 0
          ? 'in_progress'
          : 'not_started';

    onProgressUpdated?.(lecture.id, rounded, computedStatus);

    if (user && user.role !== 'admin') {
      try {
        await saveLectureProgressToFirestore(user, lecture.id, rounded, computedStatus);
      } catch {
        // Non-fatal progress sync failure
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    setStreamUrl(null);
    lastSavedSecRef.current = -1;

    resolveLectureVideoBlob(lecture)
      .then(({ blob, mimeType }) => {
        if (cancelled) return;
        const resolvedMime =
          blob.type && blob.type !== 'application/octet-stream'
            ? blob.type
            : mimeType || lecture.videoMimeType || 'video/mp4';
        const playableBlob =
          blob.type === resolvedMime
            ? blob
            : new Blob([blob], { type: resolvedMime });
        createdUrl = URL.createObjectURL(playableBlob);
        setStreamUrl(createdUrl);
        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Unable to load lecture video.'
          );
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [lecture.id]);

  const handleLoadedMetadata = () => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.playbackRate = playbackRate;
    const resumeSec =
      lecture.progress &&
      lecture.progress.status !== 'completed' &&
      lecture.progress.positionSeconds > 1
        ? lecture.progress.positionSeconds
        : 0;
    const d = isFinite(vid.duration) ? vid.duration : lecture.durationSeconds;
    if (resumeSec > 0 && resumeSec < (d || lecture.durationSeconds) - 1) {
      try {
        vid.currentTime = resumeSec;
      } catch {
        // ignore seek before ready
      }
    }
  };

  const handleTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid) return;
    const cur = vid.currentTime;
    const total = isFinite(vid.duration) ? vid.duration : lecture.durationSeconds;
    const rounded = Math.floor(cur);
    if (rounded > 0 && rounded % 5 === 0 && rounded !== lastSavedSecRef.current) {
      lastSavedSecRef.current = rounded;
      void persistProgress(cur, total);
    }
  };

  const handleEnded = () => {
    const vid = videoRef.current;
    const total =
      vid && isFinite(vid.duration) ? vid.duration : lecture.durationSeconds;
    void persistProgress(total, total, 'completed');
  };

  const handleClose = () => {
    const vid = videoRef.current;
    if (vid) {
      const total = isFinite(vid.duration) ? vid.duration : lecture.durationSeconds;
      if (vid.currentTime > 0) {
        void persistProgress(vid.currentTime, total);
      }
      vid.pause();
    }
    onClose();
  };

  const cycleSpeed = () => {
    const idx = SPEED_OPTIONS.indexOf(playbackRate);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(next);
    if (videoRef.current) {
      videoRef.current.playbackRate = next;
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#120B08]/75 dark:bg-black/85 backdrop-blur-xs ${
        isNativeSheet
          ? 'align-items-end align-items-sm-center p-0 p-sm-4'
          : 'align-items-center p-3 p-sm-4'
      }`}
    >
      <motion.div
        initial={
          isNativeSheet
            ? { opacity: 0, y: 40 }
            : { opacity: 0, scale: 0.96, y: 12 }
        }
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={
          isNativeSheet
            ? { opacity: 0, y: 32 }
            : { opacity: 0, scale: 0.96, y: 12 }
        }
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className={`card w-100 max-w-4xl max-h-[92dvh] overflow-hidden d-flex flex-column bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] shadow-2xl ${
          isNativeSheet
            ? 'rounded-t-[24px] rounded-b-none sm:rounded-[20px]'
            : 'rounded-[20px]'
        }`}
      >
        <div className="d-flex align-items-center justify-content-between gap-2 px-3 px-sm-4 py-3 border-bottom border-[#E6D9CC] dark:border-[#3D281D] bg-[#FAF7F3] dark:bg-[#261912]">
          <div className="d-flex align-items-center gap-2.5 min-w-0">
            <div className="d-flex h-9 w-9 shrink-0 align-items-center justify-content-center rounded-3 bg-[#4A2C1D] dark:bg-[#7A4928] text-white">
              <Video className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm fw-bold text-[#2B1810] dark:text-white truncate mb-0">
                Topic {lecture.topicOrder}: {lecture.topicTitle}
              </p>
              <p className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate mb-0">
                {lecture.courseCode} · {lecture.academicLevel} Video Lecture
              </p>
            </div>
          </div>

          <div className="d-flex align-items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={cycleSpeed}
              className="btn btn-outline-secondary btn-sm px-2.5 py-1.5 min-h-[38px] text-[11px] font-mono-tabular fw-semibold border-[#E6D9CC] dark:border-[#3D281D]"
              title="Playback speed"
            >
              {playbackRate}x
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="btn btn-link p-2 min-h-[42px] min-w-[42px] d-flex align-items-center justify-content-center text-[#6F4E37] hover:text-[#2B1810] dark:text-[#C9B29F] dark:hover:text-white"
              aria-label="Close video player"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-3 p-sm-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] bg-[#120B08] flex-grow-1 overflow-y-auto d-flex flex-column align-items-center justify-content-center">
          {loading && (
            <div className="py-12 text-center space-y-2 text-[#EADBC8]">
              <div className="spinner-border text-[#D4A373]" role="status" />
              <p className="text-xs mb-0">Preparing video stream...</p>
            </div>
          )}

          {error && !loading && (
            <div className="alert alert-danger d-flex align-items-center gap-2 text-xs m-3">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {streamUrl && !loading && !error && (
            <div className="w-100 ratio ratio-16x9 rounded-3 overflow-hidden bg-black">
              <video
                ref={videoRef}
                src={streamUrl}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onEnded={handleEnded}
                onError={() =>
                  setError('Unable to play this video stream on your browser.')
                }
                className="w-100 h-100"
              />
            </div>
          )}

          {lecture.description && (
            <p className="w-100 mt-3 mb-0 text-xs text-[#E7D8C9] lh-base">
              {lecture.description}
            </p>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
};
