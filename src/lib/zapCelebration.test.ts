import { afterEach, describe, expect, it } from 'vitest';
import { celebratePayment, subscribeZapCelebrations, type PaymentCelebration } from '@/lib/zapCelebration';

function capture(): { seen: PaymentCelebration[]; stop: () => void } {
  const seen: PaymentCelebration[] = [];
  const stop = subscribeZapCelebrations(celebration => seen.push(celebration));
  return { seen, stop };
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
}

describe('celebratePayment', () => {
  let stop = () => {};
  afterEach(() => stop());

  it('starts the effect above the button that was used', () => {
    const { seen, stop: unsubscribe } = capture();
    stop = unsubscribe;
    celebratePayment({ key: 'origin-visible', sats: 21, origin: rect(100, 200, 40, 40) });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ sats: 21, x: 120, y: 200, confetti: false });
  });

  it('falls back to the middle of the screen when the button is hidden', () => {
    const { seen, stop: unsubscribe } = capture();
    stop = unsubscribe;
    // A button inside a closed menu or hidden panel reports an empty box at the top-left corner.
    celebratePayment({ key: 'origin-hidden', sats: 21, origin: rect(0, 0, 0, 0) });
    expect(seen[0]).toMatchObject({ x: window.innerWidth / 2, y: window.innerHeight * 0.6 });
  });

  it('falls back to the middle of the screen when the button has scrolled out of view', () => {
    const { seen, stop: unsubscribe } = capture();
    stop = unsubscribe;
    celebratePayment({ key: 'origin-offscreen', sats: 21, origin: rect(100, -500, 40, 40) });
    expect(seen[0]).toMatchObject({ x: window.innerWidth / 2, y: window.innerHeight * 0.6 });
  });

  it('celebrates one payment only once', () => {
    const { seen, stop: unsubscribe } = capture();
    stop = unsubscribe;
    expect(celebratePayment({ key: 'repeat', sats: 500 })).toBe(true);
    expect(celebratePayment({ key: 'repeat', sats: 500 })).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].confetti).toBe(true);
  });
});
