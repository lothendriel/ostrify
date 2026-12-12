import { useEffect, useRef, useState } from 'react';
import { subscribeZapCelebrations, type PaymentCelebration } from '@/lib/zapCelebration';

const DURATION_MS = 2200;
const CONFETTI_PIECES = 48;
const COLORS = ['#facc15', '#f59e0b', '#fb923c', '#a78bfa', '#34d399', '#60a5fa'];

interface ConfettiPiece {
  left: number;
  dx: number;
  dy: number;
  rotation: number;
  color: string;
  delay: number;
}

interface Burst extends PaymentCelebration {
  pieces: ConfettiPiece[];
}

function confettiPieces(): ConfettiPiece[] {
  return Array.from({ length: CONFETTI_PIECES }, () => ({
    left: (Math.random() - 0.5) * 40,
    dx: (Math.random() - 0.5) * 360,
    dy: -(120 + Math.random() * 260),
    rotation: (Math.random() - 0.5) * 720,
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    delay: Math.random() * 120,
  }));
}

/**
 * Plays the "+N sats" float and confetti when a payment is confirmed. Mounted once at the app root.
 * It never takes pointer input, and it is silent for assistive technology except for the live announcement.
 */
export function ZapCelebrationLayer() {
  const [bursts, setBursts] = useState<Burst[]>([]);
  const [announcement, setAnnouncement] = useState('');
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    const unsubscribe = subscribeZapCelebrations((celebration) => {
      const label = `Payment sent: +${celebration.sats.toLocaleString()} sats`;
      setAnnouncement(label);
      if (celebration.reducedMotion) return;
      const burst: Burst = { ...celebration, pieces: celebration.confetti ? confettiPieces() : [] };
      setBursts(current => [...current, burst]);
      const timer = setTimeout(() => {
        pending.delete(timer);
        setBursts(current => current.filter(item => item.id !== burst.id));
      }, DURATION_MS);
      pending.add(timer);
    });
    return () => {
      unsubscribe();
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">{announcement}</div>
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[120] overflow-hidden motion-reduce:hidden">
        {bursts.map(burst => (
          <div key={burst.id} className="absolute inset-0">
            <span
              className="zap-sats-float absolute whitespace-nowrap rounded-full bg-yellow-400 px-3 py-1 text-sm font-bold text-black shadow-lg"
              style={{ left: burst.x, top: burst.y }}
            >
              +{burst.sats.toLocaleString()} sats
            </span>
            {burst.pieces.map((piece, index) => (
              <span
                key={index}
                className="zap-confetti absolute block size-2 rounded-sm"
                style={{
                  left: burst.x + piece.left,
                  top: burst.y,
                  backgroundColor: piece.color,
                  animationDelay: `${piece.delay}ms`,
                  ['--dx' as string]: `${piece.dx}px`,
                  ['--dy' as string]: `${piece.dy}px`,
                  ['--rot' as string]: `${piece.rotation}deg`,
                }}
              />
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
