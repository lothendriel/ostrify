import { useCallback, useEffect, useState } from 'react';
import { probeRelay, type RelayProbeResult } from '@/lib/relayProbe';

/** How often the Settings relay lists re-check while they are open. */
export const RELAY_HEALTH_CHECK_INTERVAL_MS = 60_000;
/** A connection error is often a dropped handshake, so one short retry avoids a false red dot. */
const RETRY_DELAY_MS = 1_200;
/** Spread the first connection attempts instead of opening every socket in the same tick. */
const PROBE_STAGGER_MS = 80;

/** Wait for `ms`, returning early if the signal is aborted. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export interface RelayHealthState {
  /** Latest result per relay URL. A missing entry means the relay is being checked. */
  results: Record<string, RelayProbeResult>;
  /** Clear the results and start a fresh round of checks. */
  checkAgain: () => void;
}

/**
 * Check each listed relay's read connection on mount, every minute, and on demand.
 * In-flight checks are aborted when the list changes or the component unmounts, and a
 * manual re-check starts fresh instead of letting stale responses overwrite new ones.
 */
export function useRelayHealth(urls: string[]): RelayHealthState {
  const key = JSON.stringify([...new Set(urls)]);
  const [results, setResults] = useState<Record<string, RelayProbeResult>>({});
  const [round, setRound] = useState(0);

  useEffect(() => {
    const list = JSON.parse(key) as string[];
    if (!list.length) return;

    const controller = new AbortController();
    let active = true;

    const check = async (url: string) => {
      let result = await probeRelay(url, { signal: controller.signal });
      if (result.reason === 'network' && !controller.signal.aborted) {
        await wait(RETRY_DELAY_MS, controller.signal);
        if (controller.signal.aborted) return;
        result = await probeRelay(url, { signal: controller.signal });
      }
      if (!active || controller.signal.aborted) return;
      setResults(current => ({ ...current, [url]: result }));
    };

    const checkAll = () => {
      if (!active) return;
      list.forEach((url, index) => {
        if (index === 0) {
          void check(url);
          return;
        }
        window.setTimeout(() => {
          if (active && !controller.signal.aborted) void check(url);
        }, index * PROBE_STAGGER_MS);
      });
    };

    checkAll();
    const interval = window.setInterval(checkAll, RELAY_HEALTH_CHECK_INTERVAL_MS);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
    };
  }, [key, round]);

  const checkAgain = useCallback(() => {
    setResults({});
    setRound(current => current + 1);
  }, []);

  return { results, checkAgain };
}
