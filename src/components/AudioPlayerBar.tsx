import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  FastForward,
  HardDrive,
  Headphones,
  Pause,
  Play,
  Rewind,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import {
  resolveLectureAudioBlob,
  saveLectureProgressToFirestore,
} from '../lib/firestoreDb';
import {
  formatDuration,
  getLectureFromVault,
} from '../lib/offlineAudioVault';
import type { LectureItem, UserProfile } from '../types';

interface AudioPlayerBarProps {
  user?: UserProfile | null;
  lecture: LectureItem;
  playlist: LectureItem[];
  onSelectLecture: (lecture: LectureItem) => void;
  onProgressUpdated: (
    lectureId: number,
    positionSeconds: number,
    status: 'not_started' | 'in_progress' | 'completed'
  ) => void;
  onClose: () => void;
  sidebarBreakpoint?: 'md' | 'lg';
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

export const AudioPlayerBar: React.FC<AudioPlayerBarProps> = ({
  user,
  lecture,
  playlist,
  onSelectLecture,
  onProgressUpdated,
  onClose,
  sidebarBreakpoint = 'md',
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const lastSavedSecRef = useRef<number>(-1);

  const { isIOS, isAndroid } = useDevicePlatform();

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isOfflineSource, setIsOfflineSource] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(lecture.durationSeconds || 0);
  const [playbackRate, setPlaybackRate] = useState(1);

  const currentIndex = playlist.findIndex((item) => item.id === lecture.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < playlist.length - 1;

  const persistProgress = async (
    lecId: number,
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

    onProgressUpdated(lecId, rounded, computedStatus);

    if (user && user.role !== 'admin') {
      try {
        await saveLectureProgressToFirestore(user, lecId, rounded, computedStatus);
      } catch {
        // Offline mode: local state stays updated
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    setIsPlaying(false);
    lastSavedSecRef.current = -1;

    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    async function loadAudio() {
      try {
        const cached = await getLectureFromVault(lecture.id);
        let blob: Blob;
        if (cached) {
          blob = cached.blob;
          if (!cancelled) setIsOfflineSource(true);
        } else {
          if (!cancelled) setIsOfflineSource(false);
          const fetched = await resolveLectureAudioBlob(lecture);
          blob = fetched.blob;
        }

        if (cancelled) return;
        const resolvedMime =
          blob.type && blob.type !== 'application/octet-stream'
            ? blob.type
            : lecture.audioMimeType || 'audio/wav';
        const playableBlob =
          blob.type === resolvedMime
            ? blob
            : new Blob([blob], { type: resolvedMime });
        const url = URL.createObjectURL(playableBlob);
        objectUrlRef.current = url;

        const audio = audioRef.current;
        if (audio) {
          audio.src = url;
          audio.playbackRate = playbackRate;
          audio.load();

          const resumeSec =
            lecture.progress &&
            lecture.progress.status !== 'completed' &&
            lecture.progress.positionSeconds > 1
              ? lecture.progress.positionSeconds
              : 0;

          let readyHandled = false;
          let resumeApplied = false;

          const applyResumeSafely = () => {
            if (resumeApplied || resumeSec <= 0) return;
            const d = isFinite(audio.duration)
              ? audio.duration
              : lecture.durationSeconds;
            if (resumeSec < (d || lecture.durationSeconds) - 1) {
              try {
                audio.currentTime = resumeSec;
                setCurrentTime(resumeSec);
                resumeApplied = true;
              } catch {
                // iOS Safari may throw InvalidStateError before first play/seekable range
              }
            }
          };

          const handleReady = () => {
            if (cancelled || readyHandled) return;
            readyHandled = true;
            const d = isFinite(audio.duration)
              ? audio.duration
              : lecture.durationSeconds;
            setDuration(d || lecture.durationSeconds);
            applyResumeSafely();
            setIsLoading(false);
            audio
              .play()
              .then(() => {
                if (!cancelled) {
                  applyResumeSafely();
                  setIsPlaying(true);
                }
              })
              .catch(() => {
                if (!cancelled) setIsPlaying(false);
              });
          };

          audio.addEventListener('loadedmetadata', handleReady, { once: true });
          audio.addEventListener('canplay', handleReady, { once: true });
          audio.addEventListener('loadeddata', handleReady, { once: true });

          // iOS Safari frequently defers loadedmetadata/canplay on blob URLs until a user tap;
          // release the Play button quickly so iPhone users are never stuck on an infinite spinner.
          window.setTimeout(() => {
            if (!cancelled && !readyHandled) {
              setDuration(lecture.durationSeconds || 0);
              setIsLoading(false);
            }
          }, 350);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to load lecture audio.'
          );
          setIsLoading(false);
        }
      }
    }

    loadAudio();

    return () => {
      cancelled = true;
      if (audioRef.current) {
        audioRef.current.pause();
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, [lecture.id]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: lecture.topicTitle,
        artist: `${lecture.courseCode} · ${lecture.academicLevel}`,
        album: lecture.courseTitle
          ? `Public Admin · ${lecture.courseTitle}`
          : `Public Admin · ${lecture.courseCode}`,
      });

      const safeSetAction = (
        action: MediaSessionAction,
        handler: MediaSessionActionHandler | null
      ) => {
        try {
          navigator.mediaSession.setActionHandler(action, handler);
        } catch {
          // Some iOS Safari versions throw for unsupported MediaSession actions
        }
      };

      safeSetAction('play', () => {
        audioRef.current?.play().catch(() => {});
        setIsPlaying(true);
      });
      safeSetAction('pause', () => {
        audioRef.current?.pause();
        setIsPlaying(false);
      });
      safeSetAction('seekbackward', () => seekBy(-15));
      safeSetAction('seekforward', () => seekBy(15));
      safeSetAction(
        'previoustrack',
        hasPrev ? () => onSelectLecture(playlist[currentIndex - 1]) : null
      );
      safeSetAction(
        'nexttrack',
        hasNext ? () => onSelectLecture(playlist[currentIndex + 1]) : null
      );
    } catch {
      // Ignore MediaSession errors on restricted WebViews
    }
  }, [lecture.id, hasPrev, hasNext]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || isLoading) return;
    if (audio.paused) {
      try {
        setError(null);
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
        setError('Tap Play again to start audio playback.');
      }
    } else {
      audio.pause();
      setIsPlaying(false);
      await persistProgress(lecture.id, audio.currentTime, duration);
    }
  };

  const seekBy = (delta: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = Math.max(0, Math.min(duration || 0, audio.currentTime + delta));
    audio.currentTime = next;
    setCurrentTime(next);
  };

  const handleSeekInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
    }
    setCurrentTime(val);
  };

  const cycleSpeed = () => {
    const idx = SPEED_OPTIONS.indexOf(playbackRate);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const cur = audio.currentTime;
    setCurrentTime(cur);
    const rounded = Math.floor(cur);
    if (rounded > 0 && rounded % 5 === 0 && rounded !== lastSavedSecRef.current) {
      lastSavedSecRef.current = rounded;
      void persistProgress(lecture.id, cur, duration);
    }
  };

  const handleEnded = async () => {
    setIsPlaying(false);
    await persistProgress(lecture.id, duration, duration, 'completed');
    if (hasNext) {
      onSelectLecture(playlist[currentIndex + 1]);
    }
  };

  const progressPct =
    duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  const mobileBottomOffset =
    sidebarBreakpoint === 'lg'
      ? 'bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-0 left-3 right-3 lg:left-64 lg:right-0'
      : 'bottom-[calc(4.85rem+env(safe-area-inset-bottom,0px))] md:bottom-0 left-3 right-3 md:left-56 lg:left-64 md:right-0';

  const platformChrome = isIOS
    ? 'rounded-[22px] md:rounded-none bg-white/92 dark:bg-[#1C120D]/92 backdrop-blur-2xl text-[#2B1810] dark:text-white border border-[#E6D9CC] dark:border-[#3D281D] md:border-x-0 md:border-b-0 shadow-[0_14px_38px_-8px_rgba(43,24,16,0.22)]'
    : isAndroid
      ? 'rounded-[20px] md:rounded-none bg-[#3E2417] dark:bg-[#1C120D] text-white border border-[#5C3A21]/60 dark:border-[#3D281D] md:border-x-0 md:border-b-0 shadow-[0_16px_40px_-8px_rgba(0,0,0,0.5)]'
      : 'rounded-2xl md:rounded-none bg-[#3E2417]/95 dark:bg-[#1C120D]/95 backdrop-blur-md text-white border border-[#5C3A21]/70 dark:border-[#3D281D] md:border-x-0 md:border-b-0 shadow-2xl';

  const mutedTextClass = isIOS
    ? 'text-[#6F4E37] dark:text-[#C9B29F]'
    : 'text-[#EADBC8] dark:text-[#C9B29F]';

  const controlHoverClass = isIOS
    ? 'text-[#6F4E37] hover:text-[#2B1810] dark:text-[#C9B29F] dark:hover:text-white'
    : 'text-[#EADBC8] hover:text-white';

  const trackBgClass = isIOS
    ? 'bg-[#E6D9CC] dark:bg-white/15'
    : 'bg-white/20';

  return (
    <motion.div
      initial={{ y: 32, opacity: 0, scale: 0.98 }}
      animate={{ y: 0, opacity: 1, scale: 1 }}
      exit={{ y: 32, opacity: 0, scale: 0.98 }}
      transition={
        isIOS
          ? { type: 'spring', stiffness: 380, damping: 32 }
          : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }
      }
      className={`fixed ${mobileBottomOffset} ${platformChrome} md:pb-safe z-40`}
    >
      <audio
        ref={audioRef}
        preload="auto"
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (audio && isFinite(audio.duration) && audio.duration > 0) {
            setDuration(audio.duration);
          }
          setIsLoading(false);
        }}
        onTimeUpdate={handleTimeUpdate}
        onEnded={handleEnded}
        onPause={() => setIsPlaying(false)}
        onPlay={() => {
          setError(null);
          setIsPlaying(true);
        }}
      />

      <div className="mx-auto flex flex-col px-3.5 py-3 sm:px-4 md:px-6 md:py-0">
        <div className="flex items-center justify-between gap-2.5 sm:gap-3 md:h-[84px]">
          {/* Left Zone: Track Artwork + Title */}
          <div className="flex min-w-0 flex-1 md:w-1/3 md:flex-none items-center gap-3">
            <motion.div
              animate={isPlaying ? { scale: [1, 1.04, 1] } : { scale: 1 }}
              transition={
                isPlaying
                  ? { duration: 1.8, repeat: Infinity, ease: 'easeInOut' }
                  : { duration: 0.2 }
              }
              className={`flex h-10 w-10 sm:h-11 sm:w-11 md:h-12 md:w-12 shrink-0 items-center justify-center bg-[#5C3A21] dark:bg-[#7A4928] text-[#FFFFFF] shadow-md ${
                isIOS ? 'rounded-[13px]' : 'rounded-[14px]'
              }`}
            >
              {isPlaying ? (
                <div className="flex items-end gap-0.5 h-4" aria-hidden="true">
                  <span className="w-1 h-4 rounded-full bg-[#FFFFFF] eq-bar" />
                  <span className="w-1 h-4 rounded-full bg-[#FFFFFF] eq-bar eq-bar-2" />
                  <span className="w-1 h-4 rounded-full bg-[#FFFFFF] eq-bar eq-bar-3" />
                </div>
              ) : (
                <Headphones className="h-4 w-4 sm:h-5 sm:w-5" />
              )}
            </motion.div>
            <div className="min-w-0">
              <p className="truncate text-xs sm:text-sm font-bold">
                Topic {lecture.topicOrder}: {lecture.topicTitle}
              </p>
              <div className={`mt-0.5 flex items-center gap-1.5 text-[11px] ${mutedTextClass}`}>
                <span className="truncate">{lecture.courseCode}</span>
                {isOfflineSource && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                        isIOS
                          ? 'text-[#5C3A21] dark:text-[#D4A373]'
                          : 'text-[#D4A373]'
                      }`}
                    >
                      <HardDrive className="h-3 w-3" />
                      <span className="hidden xs:inline sm:inline">App Vault</span>
                    </span>
                  </>
                )}
                {error && (
                  <span className="text-red-500 dark:text-red-300 truncate">
                    · {error}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Center Zone: Transport + Desktop Scrubber */}
          <div className="flex md:flex-col md:w-1/3 md:max-w-xl items-center gap-1.5 shrink-0">
            <div className="flex items-center gap-1 sm:gap-2 md:gap-4">
              <motion.button
                whileTap={{ scale: 0.88 }}
                type="button"
                disabled={!hasPrev}
                onClick={() => hasPrev && onSelectLecture(playlist[currentIndex - 1])}
                className={`flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed touch-manipulation ${controlHoverClass}`}
                aria-label="Previous lecture"
              >
                <SkipBack className="h-4 w-4 fill-current" />
              </motion.button>

              <motion.button
                whileTap={{ scale: 0.9 }}
                type="button"
                onClick={() => seekBy(-15)}
                className={`hidden md:flex h-8 items-center gap-0.5 text-[11px] font-mono-tabular cursor-pointer ${controlHoverClass}`}
                title="Back 15s"
                aria-label="Rewind 15 seconds"
              >
                <Rewind className="h-3.5 w-3.5" />
                15
              </motion.button>

              <motion.button
                whileTap={{ scale: 0.9 }}
                type="button"
                disabled={isLoading || Boolean(error)}
                onClick={togglePlay}
                className={`flex items-center justify-center bg-[#5C3A21] hover:bg-[#462B18] dark:bg-[#7A4928] dark:hover:bg-[#8F5630] text-[#FFFFFF] disabled:opacity-50 transition-colors cursor-pointer touch-manipulation shadow-md ${
                  isAndroid
                    ? 'h-11 w-11 rounded-2xl'
                    : 'h-10 w-10 rounded-full'
                }`}
                aria-label={isPlaying ? 'Pause lecture' : 'Play lecture'}
              >
                {isLoading ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#FFFFFF] border-t-transparent" />
                ) : isPlaying ? (
                  <Pause className="h-4 w-4 fill-current" />
                ) : (
                  <Play className="h-4 w-4 fill-current translate-x-0.5" />
                )}
              </motion.button>

              <motion.button
                whileTap={{ scale: 0.9 }}
                type="button"
                onClick={() => seekBy(15)}
                className={`hidden md:flex h-8 items-center gap-0.5 text-[11px] font-mono-tabular cursor-pointer ${controlHoverClass}`}
                title="Forward 15s"
                aria-label="Forward 15 seconds"
              >
                15
                <FastForward className="h-3.5 w-3.5" />
              </motion.button>

              <motion.button
                whileTap={{ scale: 0.88 }}
                type="button"
                disabled={!hasNext}
                onClick={() => hasNext && onSelectLecture(playlist[currentIndex + 1])}
                className={`flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed touch-manipulation ${controlHoverClass}`}
                aria-label="Next lecture"
              >
                <SkipForward className="h-4 w-4 fill-current" />
              </motion.button>
            </div>

            <div className="hidden md:flex w-full items-center gap-2.5">
              <span className={`w-10 text-right text-[11px] font-mono-tabular ${mutedTextClass}`}>
                {formatDuration(currentTime)}
              </span>
              <div className={`group relative flex-1 h-1.5 rounded-full ${trackBgClass}`}>
                <div
                  className={`h-full rounded-full transition-colors ${
                    isIOS ? 'bg-[#5C3A21] dark:bg-[#D4A373]' : 'bg-[#D4A373]'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, duration)}
                  step={0.5}
                  value={currentTime}
                  onChange={handleSeekInput}
                  aria-label="Seek lecture audio"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </div>
              <span className={`w-10 text-[11px] font-mono-tabular ${mutedTextClass}`}>
                {formatDuration(duration)}
              </span>
            </div>
          </div>

          {/* Right Zone: Playback Speed & Close */}
          <div className="flex md:w-1/3 items-center justify-end gap-1.5 sm:gap-2 shrink-0">
            <motion.button
              whileTap={{ scale: 0.92 }}
              type="button"
              onClick={cycleSpeed}
              className={`rounded-lg border px-2.5 py-1.5 min-h-[36px] text-[11px] font-mono-tabular font-semibold cursor-pointer touch-manipulation ${
                isIOS
                  ? 'border-[#E6D9CC] dark:border-[#3D281D] bg-[#F3ECE4] dark:bg-[#261912] text-[#2B1810] dark:text-white'
                  : 'border-white/25 bg-white/10 text-white hover:bg-white/20'
              }`}
              title="Playback speed"
            >
              {playbackRate}x
            </motion.button>

            <motion.button
              whileTap={{ scale: 0.9 }}
              type="button"
              onClick={() => {
                if (audioRef.current) {
                  void persistProgress(
                    lecture.id,
                    audioRef.current.currentTime,
                    duration
                  );
                }
                onClose();
              }}
              className={`flex h-9 w-9 items-center justify-center rounded-full cursor-pointer touch-manipulation ${
                isIOS
                  ? 'text-[#6F4E37] hover:bg-[#F3ECE4] dark:text-[#C9B29F] dark:hover:bg-white/10'
                  : 'text-[#EADBC8] hover:bg-white/10 hover:text-white'
              }`}
              aria-label="Close audio player"
            >
              <X className="h-4 w-4" />
            </motion.button>
          </div>
        </div>

        {/* Mobile Interactive Scrubber + Timestamps */}
        <div className="flex md:hidden items-center gap-2.5 pt-2.5">
          <span className={`w-9 text-[10px] font-mono-tabular shrink-0 ${mutedTextClass}`}>
            {formatDuration(currentTime)}
          </span>
          <div className={`relative flex-1 h-1.5 rounded-full ${trackBgClass}`}>
            <div
              className={`h-full rounded-full transition-all duration-100 relative ${
                isIOS ? 'bg-[#5C3A21] dark:bg-[#D4A373]' : 'bg-[#D4A373]'
              }`}
              style={{ width: `${progressPct}%` }}
            >
              {isAndroid && (
                <span
                  className="position-absolute top-1/2 end-0 -translate-y-1/2 translate-x-1/2 h-3 w-3 rounded-full bg-[#FFFFFF] shadow"
                  aria-hidden="true"
                />
              )}
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(1, duration)}
              step={0.5}
              value={currentTime}
              onChange={handleSeekInput}
              aria-label="Seek lecture audio"
              className="position-absolute inset-0 h-7 -top-2.5 w-full cursor-pointer opacity-0"
            />
          </div>
          <span className={`w-9 text-right text-[10px] font-mono-tabular shrink-0 ${mutedTextClass}`}>
            {formatDuration(duration)}
          </span>
        </div>
      </div>
    </motion.div>
  );
};
