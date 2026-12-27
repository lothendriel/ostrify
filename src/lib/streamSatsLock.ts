/**
 * Cross-tab coordination for streaming sats sessions.
 *
 * A session pays the creator once a minute, so two tabs running a session for the same stream
 * would tip twice. The Web Locks API releases the lock automatically when the tab closes.
 * Browsers without it fall back to a short localStorage lease that the holding tab refreshes.
 */

export interface StreamSatsLock {
  release(): void;
}

const WEB_LOCK_PREFIX = 'ostrify-stream-sats:';
const LEASE_PREFIX = 'ostrify-stream-sats-lock:';
const LEASE_MS = 120_000;
const LEASE_HEARTBEAT_MS = 20_000;

function newTabId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

type LeaseRecord = { tab?: unknown; expires?: unknown };

function acquireLocalLease(key: string, onLost?: () => void): StreamSatsLock | null {
  const storageKey = `${LEASE_PREFIX}${key}`;
  const tab = newTabId();
  let timer: number | undefined;
  let lost = false;

  const readLease = (): LeaseRecord | null => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed as LeaseRecord : null;
    } catch {
      return null;
    }
  };
  const heldByOther = (record: LeaseRecord | null) =>
    !!record && record.tab !== tab && typeof record.expires === 'number' && record.expires > Date.now();
  const writeLease = () => {
    localStorage.setItem(storageKey, JSON.stringify({ tab, expires: Date.now() + LEASE_MS }));
  };
  const stopTimer = () => {
    if (timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };
  const lose = () => {
    stopTimer();
    if (lost) return;
    lost = true;
    onLost?.();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey || !event.newValue) return;
    try {
      const parsed: unknown = JSON.parse(event.newValue);
      if (parsed && typeof parsed === 'object' && (parsed as LeaseRecord).tab !== tab) lose();
    } catch {
      // A malformed value cannot be another tab's lease.
    }
  };

  try {
    if (heldByOther(readLease())) return null;
    writeLease();
    // If two tabs wrote at once, only the tab that still owns the stored lease may keep the session.
    if (readLease()?.tab !== tab) return null;
    timer = window.setInterval(() => {
      if (heldByOther(readLease())) {
        lose();
        return;
      }
      try {
        writeLease();
      } catch {
        // Storage became unavailable; keep running this tab's session.
      }
    }, LEASE_HEARTBEAT_MS);
    window.addEventListener('storage', onStorage);
  } catch {
    // Storage is unavailable, so there is nothing to coordinate with.
    return { release() {} };
  }

  return {
    release: () => {
      stopTimer();
      window.removeEventListener('storage', onStorage);
      const record = readLease();
      if (record && record.tab === tab) {
        try {
          localStorage.removeItem(storageKey);
        } catch {
          // Nothing left to clean up.
        }
      }
    },
  };
}

/**
 * Claim a browser-wide lock for a stream's streaming sats session.
 * Returns null when another tab holds it. `onLost` runs only in the localStorage fallback,
 * when another tab takes over the lease.
 */
export async function acquireStreamSatsLock(key: string, onLost?: () => void): Promise<StreamSatsLock | null> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return acquireLocalLease(key, onLost);

  let releaseHeld: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { releaseHeld = resolve; });
  let settle: ((lock: Lock | null) => void) | undefined;
  const granted = new Promise<Lock | null>((resolve) => { settle = resolve; });

  let request: Promise<unknown>;
  try {
    request = locks.request(`${WEB_LOCK_PREFIX}${key}`, { ifAvailable: true }, (lock) => {
      settle?.(lock);
      if (!lock) return undefined;
      return held;
    });
  } catch {
    return acquireLocalLease(key, onLost);
  }
  // A lock manager failure must not leave the start waiting forever.
  void request.catch(() => settle?.(null));

  const lock = await granted;
  if (!lock) return null;
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      releaseHeld?.();
    },
  };
}
