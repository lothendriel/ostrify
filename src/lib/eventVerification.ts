/**
 * Signature verification for relay events, off the main thread.
 *
 * Verifying one event takes a few milliseconds of pure JavaScript, and a busy feed delivers
 * thousands of events, which is enough to freeze scrolling while they are checked. This class
 * spreads the work over a small pool of workers (sized to leave a core for the page) and batches
 * events so the message overhead stays small. Successful checks are remembered in the shared
 * verified-event cache; a failed check is never cached. When workers are unavailable (older
 * browsers, tests, a strict CSP) verification falls back to the main thread.
 */
import type { NostrEvent } from '@nostrify/nostrify';
import { getEventHash } from 'nostr-tools';

import { isVerifiedCached, markVerified, rememberVerified, verifyEventCached } from './verifiedEvents';

export interface VerificationWorker {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror?: ((event: ErrorEvent) => void) | null;
}

export interface EventVerifierOptions {
  /** Create one worker; return null when workers cannot be used. */
  createWorker?: () => VerificationWorker | null;
  workerCount?: number;
  batchSize?: number;
  /** How to defer a flush so events arriving in the same tick share one batch. */
  schedule?: (flush: () => void) => void;
}

interface QueuedEvent {
  event: NostrEvent;
  resolve: (ok: boolean) => void;
}

interface InFlightBatch {
  worker: VerificationWorker;
  items: QueuedEvent[];
}

const DEFAULT_BATCH_SIZE = 64;

function defaultCreateWorker(): VerificationWorker | null {
  if (typeof Worker === 'undefined') return null;
  return new Worker(new URL('../workers/verifyEvents.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as VerificationWorker;
}

function defaultWorkerCount(): number {
  const cores = typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
    ? navigator.hardwareConcurrency
    : 2;
  return Math.max(1, Math.min(3, Math.floor(cores / 2)));
}

export class EventVerifier {
  private readonly workers: VerificationWorker[] = [];
  private workersCreated = false;
  private nextWorker = 0;
  private nextBatchId = 1;
  private readonly batches = new Map<number, InFlightBatch>();
  private readonly queue: QueuedEvent[] = [];
  private flushScheduled = false;
  private readonly schedule: (flush: () => void) => void;
  private readonly batchSize: number;

  constructor(private readonly options: EventVerifierOptions = {}) {
    this.schedule = options.schedule ?? ((flush) => { setTimeout(flush, 0); });
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  /** Resolves true only when the event's signature (or, for gift wraps, its id) checks out. */
  verify(event: NostrEvent): Promise<boolean> {
    // Relays cannot check gift-wrap signatures because the wrap is signed by a throwaway key;
    // only the id hash is verified, matching the previous synchronous behaviour.
    if (event.kind === 1059 || event.kind === 21059) {
      let ok: boolean;
      try {
        ok = event.id === getEventHash(event);
      } catch {
        return Promise.resolve(false);
      }
      if (ok) rememberVerified(event);
      return Promise.resolve(ok);
    }
    if (isVerifiedCached(event)) {
      // A duplicate from another relay or query: still mark this copy, because app code calls
      // nostr-tools verifyEvent() on the object itself and would otherwise re-check it.
      markVerified(event);
      return Promise.resolve(true);
    }
    if (!this.ensureWorkers().length) return Promise.resolve(verifyEventCached(event));
    return new Promise<boolean>((resolve) => {
      this.queue.push({ event, resolve });
      this.requestFlush();
    });
  }

  private ensureWorkers(): VerificationWorker[] {
    if (this.workers.length || this.workersCreated) return this.workers;
    this.workersCreated = true;
    const create = this.options.createWorker ?? defaultCreateWorker;
    const count = this.options.workerCount ?? defaultWorkerCount();
    for (let i = 0; i < count; i++) {
      try {
        const worker = create();
        if (!worker) break;
        worker.onmessage = (message) => this.onResults(worker, message.data);
        worker.onerror = () => this.failWorker(worker);
        this.workers.push(worker);
      } catch {
        break;
      }
    }
    return this.workers;
  }

  private requestFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.schedule(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }

  private flush(): void {
    while (this.queue.length && this.workers.length) {
      const worker = this.workers[this.nextWorker % this.workers.length];
      this.nextWorker += 1;
      const items = this.queue.splice(0, this.batchSize);
      const id = this.nextBatchId++;
      this.batches.set(id, { worker, items });
      try {
        worker.postMessage({ id, events: items.map((item) => item.event) });
      } catch {
        this.batches.delete(id);
        this.failBatch(items);
      }
    }
  }

  private onResults(worker: VerificationWorker, data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const { id, results } = data as { id?: unknown; results?: unknown };
    if (typeof id !== 'number') return;
    const batch = this.batches.get(id);
    if (!batch || batch.worker !== worker) return;
    this.batches.delete(id);
    const verdicts = Array.isArray(results) ? results : [];
    batch.items.forEach((item, index) => {
      const ok = verdicts[index] === true;
      if (ok) {
        rememberVerified(item.event);
        markVerified(item.event);
      }
      item.resolve(ok);
    });
  }

  /** A worker crashed: finish its batches on the main thread and stop using it. */
  private failWorker(worker: VerificationWorker): void {
    const index = this.workers.indexOf(worker);
    if (index >= 0) this.workers.splice(index, 1);
    for (const [id, batch] of this.batches) {
      if (batch.worker !== worker) continue;
      this.batches.delete(id);
      this.failBatch(batch.items);
    }
  }

  private failBatch(items: QueuedEvent[]): void {
    for (const item of items) item.resolve(verifyEventCached(item.event));
  }
}

let sharedVerifier: EventVerifier | undefined;

/** The app-wide verifier: one worker pool shared by every relay. */
export function getEventVerifier(): EventVerifier {
  sharedVerifier ??= new EventVerifier();
  return sharedVerifier;
}
