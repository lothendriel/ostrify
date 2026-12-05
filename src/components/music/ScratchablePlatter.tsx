import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { usePlayer } from '@/hooks/usePlayer';
import { cn } from '@/lib/utils';

/** 33⅓ rpm: one full turn every 1.8 seconds. */
const SPIN_DEG_PER_MS = 360 / 1800;
/** How much audio one full turn of the hand scrubs through. */
const SCRATCH_SECONDS_PER_TURN = 1.8;
/** Throttle seeks so the audio element is not flooded while dragging. */
const SEEK_INTERVAL_MS = 60;

interface ScratchState {
  pointerId: number;
  lastAngle: number;
  base: number;
  turned: number;
  lastSeek: number;
  pendingTarget?: number;
  timer?: number;
}

function pointerAngle(event: PointerEvent<HTMLDivElement>): number {
  const rect = event.currentTarget.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return Math.atan2(event.clientY - cy, event.clientX - cx) * (180 / Math.PI);
}

/**
 * Spins its child like a record while `enabled` and playing. When enabled, press
 * and drag in a circle to "scratch": the audio position follows the hand.
 */
export function ScratchablePlatter({ enabled, className, children }: { enabled: boolean; className?: string; children: ReactNode }) {
  const { getPlaybackElement, isPlaying, progress, duration, seek } = usePlayer();
  const [scratching, setScratching] = useState(false);
  const platterRef = useRef<HTMLDivElement>(null);
  const angleRef = useRef(0);
  const scratchRef = useRef<ScratchState | null>(null);

  // Keep the platter rotation continuous across pause/resume and scratches.
  useEffect(() => {
    const platter = platterRef.current;
    if (!enabled || !platter) {
      if (platter) platter.style.transform = '';
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.min(now - last, 100);
      last = now;
      if (!scratchRef.current && isPlaying) angleRef.current = (angleRef.current + elapsed * SPIN_DEG_PER_MS) % 360;
      platter.style.transform = `rotate(${angleRef.current}deg)`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [enabled, isPlaying]);

  const flush = (state: ScratchState) => {
    if (state.pendingTarget !== undefined) {
      seek(state.pendingTarget);
      state.pendingTarget = undefined;
    }
  };

  const handleDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0) return;
    const audio = getPlaybackElement();
    const base = Number.isFinite(audio?.currentTime) ? audio!.currentTime : progress;
    scratchRef.current = { pointerId: event.pointerId, lastAngle: pointerAngle(event), base, turned: 0, lastSeek: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
    setScratching(true);
  };

  const handleMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = scratchRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const angle = pointerAngle(event);
    let delta = angle - state.lastAngle;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    state.lastAngle = angle;
    state.turned += delta;
    angleRef.current = (angleRef.current + delta + 360) % 360;
    if (platterRef.current) platterRef.current.style.transform = `rotate(${angleRef.current}deg)`;

    const max = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    const target = Math.min(max, Math.max(0, state.base + (state.turned / 360) * SCRATCH_SECONDS_PER_TURN));
    const now = performance.now();
    if (now - state.lastSeek >= SEEK_INTERVAL_MS) {
      state.lastSeek = now;
      state.pendingTarget = undefined;
      seek(target);
    } else {
      // Trailing edge: make sure the final position lands even if the hand stops mid-throttle.
      state.pendingTarget = target;
      if (state.timer === undefined) {
        state.timer = window.setTimeout(() => {
          state.timer = undefined;
          if (scratchRef.current === state) {
            state.lastSeek = performance.now();
            flush(state);
          }
        }, SEEK_INTERVAL_MS);
      }
    }
  };

  const handleUp = (event: PointerEvent<HTMLDivElement>) => {
    const state = scratchRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    window.clearTimeout(state.timer);
    state.timer = undefined;
    flush(state);
    scratchRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setScratching(false);
  };

  // The platter is clipped here. A rotated box's corners otherwise count as scrollable overflow for the
  // enclosing scroll container (the listening room), so its scrollbar flickers in and out as the record turns.
  return (
    <div
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerCancel={handleUp}
      title={enabled ? 'Press and drag the record to scratch' : undefined}
      className={cn(
        'flex items-center justify-center overflow-hidden',
        enabled ? 'touch-none select-none' : 'pointer-events-none',
        enabled && (scratching ? 'cursor-grabbing' : 'cursor-grab'),
        className,
      )}
    >
      <div ref={platterRef} className="flex size-full items-center justify-center will-change-transform">
        {children}
      </div>
    </div>
  );
}
