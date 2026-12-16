import React, { useEffect, useRef, useState } from 'react';
import { Bot } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { StudentAiTutorPanel } from './StudentAiTutorPanel';
import type { UserProfile } from '../types';

const STORAGE_KEY = 'ges_floating_chatbot_pos_v1';
const FAB_SIZE = 56;
const MARGIN_X = 14;
const MARGIN_TOP = 16;
const MARGIN_BOTTOM = 88;

interface FloatingPosition {
  x: number;
  y: number;
}

interface FloatingAiChatbotProps {
  user: UserProfile;
  selectedLevel: string;
  selectedSemester?: 1 | 2;
  selectedSessionId?: number | null;
  selectedCourseId?: number | null;
  selectedCourseLabel?: string | null;
  hasAudioPlayer?: boolean;
  isOpen: boolean;
  onToggleOpen: (nextOpen: boolean) => void;
}

function getBottomReserve(hasAudioPlayer: boolean): number {
  if (typeof window === 'undefined') return 92;
  const vw = window.innerWidth;
  if (vw < 768) {
    return hasAudioPlayer ? 204 : 92;
  }
  return hasAudioPlayer ? 104 : 24;
}

function getDefaultPosition(hasAudioPlayer = false): FloatingPosition {
  if (typeof window === 'undefined') {
    return { x: 24, y: 240 };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const bottomSafe = getBottomReserve(hasAudioPlayer);
  return {
    x: Math.max(MARGIN_X, vw - FAB_SIZE - 16),
    y: Math.max(MARGIN_TOP, vh - FAB_SIZE - bottomSafe),
  };
}

function clampPosition(pos: FloatingPosition, hasAudioPlayer = false): FloatingPosition {
  if (typeof window === 'undefined') return pos;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxX = Math.max(MARGIN_X, vw - FAB_SIZE - MARGIN_X);
  const bottomReserve = Math.max(
    vw < 768 ? MARGIN_BOTTOM : 20,
    getBottomReserve(hasAudioPlayer)
  );
  const maxY = Math.max(MARGIN_TOP, vh - FAB_SIZE - bottomReserve);

  return {
    x: Math.min(Math.max(MARGIN_X, pos.x), maxX),
    y: Math.min(Math.max(MARGIN_TOP, pos.y), maxY),
  };
}

function readStoredPosition(): FloatingPosition {
  if (typeof window === 'undefined') return getDefaultPosition();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FloatingPosition>;
      if (
        typeof parsed.x === 'number' &&
        Number.isFinite(parsed.x) &&
        typeof parsed.y === 'number' &&
        Number.isFinite(parsed.y)
      ) {
        return clampPosition({ x: parsed.x, y: parsed.y });
      }
    }
  } catch {
    // ignore storage errors
  }
  return getDefaultPosition();
}

export const FloatingAiChatbot: React.FC<FloatingAiChatbotProps> = ({
  user,
  selectedLevel,
  selectedSemester,
  selectedSessionId,
  selectedCourseId,
  selectedCourseLabel,
  hasAudioPlayer = false,
  isOpen,
  onToggleOpen,
}) => {
  const [pos, setPos] = useState<FloatingPosition>(() => readStoredPosition());
  const [isDragging, setIsDragging] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const dragRef = useRef<{
    pointerId: number | null;
    startClientX: number;
    startClientY: number;
    startPosX: number;
    startPosY: number;
    moved: boolean;
  }>({
    pointerId: null,
    startClientX: 0,
    startClientY: 0,
    startPosX: 0,
    startPosY: 0,
    moved: false,
  });

  // Re-clamp launcher inside viewport whenever window resizes, rotates, or audio player opens/closes
  useEffect(() => {
    const handleResize = () => {
      setPos((prev) => clampPosition(prev, hasAudioPlayer));
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [hasAudioPlayer]);

  const persistPos = (next: FloatingPosition) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPosX: pos.x,
      startPosY: pos.y,
      moved: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current.pointerId !== e.pointerId) return;
    const dx = e.clientX - dragRef.current.startClientX;
    const dy = e.clientY - dragRef.current.startClientY;
    if (!dragRef.current.moved && Math.hypot(dx, dy) > 6) {
      dragRef.current.moved = true;
    }
    const next = clampPosition(
      {
        x: dragRef.current.startPosX + dx,
        y: dragRef.current.startPosY + dy,
      },
      hasAudioPlayer
    );
    setPos(next);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
    const wasDrag = dragRef.current.moved;
    dragRef.current.pointerId = null;
    setIsDragging(false);

    if (wasDrag) {
      persistPos(pos);
    } else {
      onToggleOpen(!isOpen);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current.pointerId !== e.pointerId) return;
    dragRef.current.pointerId = null;
    setIsDragging(false);
  };

  // Position floating chat panel nicely relative to screen side on desktop
  const openRightSide =
    typeof window === 'undefined' ? true : pos.x + FAB_SIZE / 2 >= window.innerWidth / 2;

  return (
    <>
      {/* Floating Dedicated AI Chat Window */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            key="floating-ai-window"
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 18, scale: 0.96 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="fixed z-50 d-flex flex-column overflow-hidden rounded-4 border border-[#E6D9CC] dark:border-[#3D281D] bg-[#FFFFFF] dark:bg-[#1C120D] shadow-2xl"
            style={{
              width: expanded
                ? 'min(94vw, 560px)'
                : 'min(94vw, 400px)',
              height: expanded
                ? 'min(82dvh, 690px)'
                : 'min(72dvh, 540px)',
              bottom: 'max(86px, env(safe-area-inset-bottom, 20px))',
              right: openRightSide ? '16px' : undefined,
              left: openRightSide ? undefined : '16px',
            }}
          >
            <StudentAiTutorPanel
              user={user}
              compact
              expanded={expanded}
              onToggleExpand={() => setExpanded((prev) => !prev)}
              onClose={() => onToggleOpen(false)}
              selectedLevel={selectedLevel}
              selectedSemester={selectedSemester}
              selectedSessionId={selectedSessionId}
              selectedCourseId={selectedCourseId}
              selectedCourseLabel={selectedCourseLabel}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Movable Draggable Circular AI Chatbot Icon */}
      <motion.button
        type="button"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        whileHover={isDragging ? undefined : { scale: 1.06 }}
        whileTap={isDragging ? undefined : { scale: 0.94 }}
        aria-label={isOpen ? 'Close AI Assistant' : 'Open AI Assistant'}
        title="Drag to move · Tap to open AI Assistant"
        className={`fixed z-50 d-flex align-items-center justify-content-center rounded-circle border-2 shadow-lg select-none ${
          isOpen
            ? 'bg-[#7A4928] border-white/85 text-white'
            : 'bg-[#4A2C1D] dark:bg-[#7A4928] border-white/30 text-white'
        }`}
        style={{
          left: `${pos.x}px`,
          top: `${pos.y}px`,
          width: `${FAB_SIZE}px`,
          height: `${FAB_SIZE}px`,
          touchAction: 'none',
          cursor: isDragging ? 'grabbing' : 'grab',
        }}
      >
        <Bot className="h-6 w-6 pointer-events-none" />
      </motion.button>
    </>
  );
};
