/**
 * Celebrations for confirmed payments. Any successful payment in Ostrify calls `celebratePayment` once.
 * Payments above `CONFETTI_THRESHOLD_SATS` also get a confetti burst. Motion is skipped for users who
 * prefer reduced motion, but the amount is still announced to screen readers.
 */
export const CONFETTI_THRESHOLD_SATS = 121;
/** Recent payments already celebrated, so one payment never triggers the effect twice. */
const MAX_REMEMBERED = 100;

export interface PaymentCelebration {
  id: number;
  sats: number;
  /** Where the effect starts, in viewport coordinates. Defaults to the lower middle of the screen. */
  x: number;
  y: number;
  confetti: boolean;
  reducedMotion: boolean;
}

type Listener = (celebration: PaymentCelebration) => void;

const listeners = new Set<Listener>();
const celebrated = new Set<string>();
let nextId = 1;

export function subscribeZapCelebrations(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Celebrate a confirmed payment. `key` identifies the payment (for example its invoice), so repeated
 * confirmations of the same payment are ignored.
 */
export function celebratePayment({ key, sats, origin }: { key: string; sats: number; origin?: DOMRect }): boolean {
  if (!Number.isFinite(sats) || sats <= 0 || celebrated.has(key)) return false;
  celebrated.add(key);
  if (celebrated.size > MAX_REMEMBERED) {
    const oldest = celebrated.values().next().value;
    if (oldest !== undefined) celebrated.delete(oldest);
  }
  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A button that is hidden (closed menu, collapsed panel) or scrolled away reports a box that is
  // empty or outside the screen. Starting there would play the effect where nobody can see it.
  const visible = !!origin && origin.width > 0 && origin.height > 0
    && origin.right > 0 && origin.left < window.innerWidth
    && origin.top > 0 && origin.top < window.innerHeight;
  const x = visible ? origin.left + origin.width / 2 : window.innerWidth / 2;
  const y = visible ? origin.top : window.innerHeight * 0.6;
  const celebration: PaymentCelebration = {
    id: nextId++,
    sats: Math.floor(sats),
    x,
    y,
    confetti: sats > CONFETTI_THRESHOLD_SATS,
    reducedMotion,
  };
  for (const listener of listeners) listener(celebration);
  return true;
}
