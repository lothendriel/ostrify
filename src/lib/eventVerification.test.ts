import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getEventHash, verifiedSymbol } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';

import { EventVerifier, type VerificationWorker } from './eventVerification';

const sk = generateSecretKey();

function signedEvent(id: number, kind = 1): NostrEvent {
  return JSON.parse(JSON.stringify(finalizeEvent({ kind, created_at: 1700000000 + id, tags: [], content: `event ${id}` }, sk))) as NostrEvent;
}

class FakeWorker implements VerificationWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: { id: number; events: NostrEvent[] }[] = [];
  postMessage(message: unknown): void {
    this.posted.push(message as { id: number; events: NostrEvent[] });
  }
  respond(batchIndex: number, results: boolean[]): void {
    const batch = this.posted[batchIndex];
    this.onmessage?.({ data: { id: batch.id, results } } as MessageEvent);
  }
  crash(): void {
    this.onerror?.(new ErrorEvent('error'));
  }
}

describe('EventVerifier', () => {
  it('sends events to the worker and resolves with its verdict', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });

    const event = signedEvent(1);
    const verdict = verifier.verify(event);
    expect(worker.posted).toHaveLength(1);
    expect(worker.posted[0].events).toHaveLength(1);

    worker.respond(0, [true]);
    await expect(verdict).resolves.toBe(true);
    // The main-thread copy is marked so later verifyEvent() calls by app code are instant.
    expect((event as unknown as Record<symbol, boolean>)[verifiedSymbol]).toBe(true);
  });

  it('marks a duplicate of an already verified event without asking the worker again', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const event = signedEvent(4);
    const first = verifier.verify(event);
    worker.respond(0, [true]);
    await first;

    const duplicate = JSON.parse(JSON.stringify(event)) as NostrEvent;
    await expect(verifier.verify(duplicate)).resolves.toBe(true);
    expect(worker.posted).toHaveLength(1);
    expect((duplicate as unknown as Record<symbol, boolean>)[verifiedSymbol]).toBe(true);
  });

  it('leaves an event the worker rejected unmarked', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const event = signedEvent(3);

    const verdict = verifier.verify(event);
    worker.respond(0, [false]);
    await expect(verdict).resolves.toBe(false);
    expect((event as unknown as Record<symbol, boolean>)[verifiedSymbol]).toBeUndefined();
  });

  it('resolves false for events the worker rejects and checks them again next time', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const event = signedEvent(2);

    const first = verifier.verify(event);
    worker.respond(0, [false]);
    await expect(first).resolves.toBe(false);

    const second = verifier.verify(event);
    expect(worker.posted).toHaveLength(2);
    worker.respond(1, [true]);
    await expect(second).resolves.toBe(true);
  });

  it('batches events queued in the same tick into one worker message', async () => {
    const worker = new FakeWorker();
    let pendingFlush: (() => void) | undefined;
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => {
        pendingFlush = flush;
      },
    });

    const verdicts = [verifier.verify(signedEvent(10)), verifier.verify(signedEvent(11)), verifier.verify(signedEvent(12))];
    expect(worker.posted).toHaveLength(0);

    pendingFlush?.();
    expect(worker.posted).toHaveLength(1);
    expect(worker.posted[0].events).toHaveLength(3);

    worker.respond(0, [true, false, true]);
    await expect(Promise.all(verdicts)).resolves.toEqual([true, false, true]);
  });

  it('reuses a cached verdict instead of asking the worker again', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const event = signedEvent(20);

    const first = verifier.verify(event);
    worker.respond(0, [true]);
    await first;

    await expect(verifier.verify(event)).resolves.toBe(true);
    expect(worker.posted).toHaveLength(1);
  });

  it('verifies synchronously when no worker is available', async () => {
    const verifier = new EventVerifier({ createWorker: () => null });
    const good = signedEvent(30);
    const tampered = JSON.parse(JSON.stringify({ ...good, content: 'changed' })) as NostrEvent;

    await expect(verifier.verify(good)).resolves.toBe(true);
    await expect(verifier.verify(tampered)).resolves.toBe(false);
  });

  it('falls back to synchronous verification when creating the worker throws', async () => {
    const verifier = new EventVerifier({
      createWorker: () => {
        throw new Error('blocked by CSP');
      },
    });
    await expect(verifier.verify(signedEvent(31))).resolves.toBe(true);
  });

  it('checks gift wraps by id hash without sending them to the worker', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const wrap = signedEvent(40, 1059);
    expect(wrap.id).toBe(getEventHash(wrap));

    await expect(verifier.verify(wrap)).resolves.toBe(true);
    expect(worker.posted).toHaveLength(0);

    const forged = { ...signedEvent(41, 1059), content: 'forged' };
    await expect(verifier.verify(forged)).resolves.toBe(false);
  });

  it('verifies on the main thread if a worker fails while a batch is in flight', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const event = signedEvent(50);
    const verdict = verifier.verify(event);
    expect(worker.posted).toHaveLength(1);

    worker.crash();
    await expect(verdict).resolves.toBe(true);
  });

  it('resolves false instead of throwing synchronously for malformed gift wraps', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const malformed = {
      id: '0'.repeat(64),
      pubkey: '0'.repeat(64),
      sig: '0'.repeat(128),
      kind: 1059,
      created_at: 'not-a-number',
      tags: 'not-an-array',
      content: 5,
    } as unknown as NostrEvent;

    await expect(verifier.verify(malformed)).resolves.toBe(false);
    expect(worker.posted).toHaveLength(0);
  });

  it('rejects a cache-hit triplet whose fields throw during id hashing', async () => {
    const worker = new FakeWorker();
    const verifier = new EventVerifier({
      createWorker: () => worker,
      workerCount: 1,
      schedule: (flush) => flush(),
    });
    const valid = signedEvent(60);
    const first = verifier.verify(valid);
    worker.respond(0, [true]);
    await expect(first).resolves.toBe(true);

    const poisoned = {
      ...valid,
      tags: 'not-an-array',
    } as unknown as NostrEvent;
    const second = verifier.verify(poisoned);
    worker.respond(1, [false]);
    await expect(second).resolves.toBe(false);
  });
});
