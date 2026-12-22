import type { NPool, NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { describe, expect, it, vi } from 'vitest';
import { fetchProfileEvents } from '@/lib/profileBatch';

const PUBKEY = 'a'.repeat(64);
const READ = 'wss://read.example';
const READ_TWO = 'wss://read-two.example';
const WRITE = 'wss://write.example/';

type RelayMessage =
  | ['EVENT', string, NostrEvent]
  | ['EOSE', string]
  | ['CLOSED', string, string];

type RelayHandler = (filters: NostrFilter[], options: { signal?: AbortSignal }) => AsyncGenerator<RelayMessage>;
type PoolQuery = (filters: NostrFilter[], options?: { signal?: AbortSignal }) => Promise<NostrEvent[]>;

function kind0(id: string, content = '{"name":"Alice"}', pubkey = PUBKEY): NostrEvent {
  return {
    id,
    pubkey,
    kind: 0,
    created_at: 100,
    content,
    tags: [],
    sig: '0'.repeat(128),
  };
}

function kind10002(id: string, writeRelays: string[], pubkey = PUBKEY): NostrEvent {
  return {
    id,
    pubkey,
    kind: 10002,
    created_at: 100,
    content: '',
    tags: writeRelays.map(relay => ['r', relay, 'write']),
    sig: '0'.repeat(128),
  };
}

function eoseWith(event: NostrEvent): RelayHandler {
  return async function* () {
    yield ['EVENT', 'sub', event];
    yield ['EOSE', 'sub'];
  };
}

const eoseEmpty: RelayHandler = async function* () {
  yield ['EOSE', 'sub'];
};

const fail: RelayHandler = async function* () {
  await Promise.reject(new Error('relay offline'));
  yield ['EOSE', 'sub'];
};

function hangingWith(event?: NostrEvent): RelayHandler {
  return async function* () {
    if (event) yield ['EVENT', 'sub', event];
    // Deliberately ignore the abort signal to make sure callers still return on time.
    await new Promise<void>(() => {});
  };
}

function createPool(handlers: Record<string, RelayHandler>, queryImpl: PoolQuery = async () => []) {
  const query = vi.fn(queryImpl);
  const relay = (url: string) => ({
    req: (filters: NostrFilter[], options: { signal?: AbortSignal } = {}) => {
      const handler = handlers[url];
      if (!handler) {
        return (async function* (): AsyncGenerator<RelayMessage> {
          await Promise.reject(new Error(`Unexpected relay ${url}`));
          yield ['EOSE', 'sub'];
        })();
      }
      return handler(filters, options);
    },
  });
  return { pool: { relay, query } as unknown as NPool, query };
}

describe('fetchProfileEvents', () => {
  it('returns a profile when a relay sends EOSE with an event', async () => {
    const event = kind0('1'.repeat(64));
    const { pool } = createPool({ [READ]: eoseWith(event) });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ], outbox: false, timeoutMs: 200 });

    expect(result.events).toEqual([event]);
    expect(result.answered).toBe(true);
    expect(result.complete).toBe(true);
    expect(result.failed).toBe(false);
    expect(result.completedRelays).toEqual([READ]);
    expect(result.incompleteRelays).toEqual([]);
    expect(result.failedRelays).toEqual([]);
  });

  it('confirms absence only when every relay sends EOSE with no event', async () => {
    const { pool } = createPool({ [READ]: eoseEmpty, [READ_TWO]: eoseEmpty });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ, READ_TWO], outbox: false, timeoutMs: 200 });

    expect(result.events).toEqual([]);
    expect(result.answered).toBe(true);
    expect(result.complete).toBe(true);
    expect(result.failed).toBe(false);
    expect(result.completedRelays).toEqual([READ, READ_TWO].sort());
  });

  it('preserves events received before a timeout and reports the missing EOSE', async () => {
    const event = kind0('1'.repeat(64));
    const { pool } = createPool({ [READ]: hangingWith(event) });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ], outbox: false, timeoutMs: 60 });

    expect(result.events).toEqual([event]);
    expect(result.answered).toBe(false);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
    expect(result.completedRelays).toEqual([]);
    expect(result.incompleteRelays).toEqual([READ]);
    expect(result.failedRelays).toEqual([READ]);
  });

  it('resolves early after one relay answers plus a short grace period', async () => {
    const { pool } = createPool({ [READ]: eoseEmpty, [READ_TWO]: hangingWith() });
    const startedAt = Date.now();

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ, READ_TWO], outbox: false, timeoutMs: 2000 });

    expect(Date.now() - startedAt).toBeLessThan(1200);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
    expect(result.completedRelays).toEqual([READ]);
    expect(result.incompleteRelays).toEqual([READ_TWO]);
    // Being cut off by the grace period is incomplete, not a relay failure.
    expect(result.failedRelays).toEqual([]);
  });

  it('waits for every relay when waitForAll is requested', async () => {
    const { pool } = createPool({ [READ]: eoseEmpty, [READ_TWO]: hangingWith() });
    const startedAt = Date.now();

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ, READ_TWO], outbox: false, timeoutMs: 120, waitForAll: true });

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(80);
    expect(result.complete).toBe(false);
    expect(result.completedRelays).toEqual([READ]);
    expect(result.incompleteRelays).toEqual([READ_TWO]);
    expect(result.failedRelays).toEqual([READ_TWO]);
  });

  it('does not treat one failing relay plus one empty EOSE as confirmed absence', async () => {
    const { pool } = createPool({ [READ]: fail, [READ_TWO]: eoseEmpty });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ, READ_TWO], outbox: false, timeoutMs: 200 });

    expect(result.events).toEqual([]);
    expect(result.answered).toBe(true);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
    expect(result.completedRelays).toEqual([READ_TWO]);
    expect(result.incompleteRelays).toEqual([READ]);
    expect(result.failedRelays).toEqual([READ]);
  });

  it('treats an explicit empty relay list as failed instead of using pool routing', async () => {
    const queryImpl: PoolQuery = async () => [];
    const { pool, query } = createPool({}, queryImpl);

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [], timeoutMs: 100 });

    expect(query).not.toHaveBeenCalled();
    expect(result.events).toEqual([]);
    expect(result.answered).toBe(false);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
  });

  it('reports an outbox relay-list lookup failure as incomplete', async () => {
    const handler: RelayHandler = async function* (filters) {
      if ((filters[0]?.kinds ?? []).includes(10002)) throw new Error('kind 10002 lookup failed');
      yield ['EOSE', 'sub'];
    };
    const { pool } = createPool({ [READ]: handler });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ], outbox: true, timeoutMs: 300 });

    expect(result.events).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
    expect(result.incompleteRelays).toEqual([READ]);
    expect(result.failedRelays).toEqual([READ]);
  });

  it('finds a profile published only to an author write relay', async () => {
    const event = kind0('1'.repeat(64));
    const list = kind10002('2'.repeat(64), [WRITE]);
    const readHandler: RelayHandler = async function* (filters) {
      if ((filters[0]?.kinds ?? []).includes(10002)) {
        yield ['EVENT', 'sub', list];
        yield ['EOSE', 'sub'];
      } else {
        yield ['EOSE', 'sub'];
      }
    };
    const { pool } = createPool({ [READ]: readHandler, [WRITE]: eoseWith(event) });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ], outbox: true, timeoutMs: 500 });

    expect(result.events).toEqual([event]);
    expect(result.complete).toBe(true);
    expect(result.failed).toBe(false);
    expect(result.completedRelays).toEqual([READ, WRITE]);
  });

  it('reports a failed outbox profile query as incomplete instead of confirming absence', async () => {
    const list = kind10002('2'.repeat(64), [WRITE]);
    const readHandler: RelayHandler = async function* (filters) {
      if ((filters[0]?.kinds ?? []).includes(10002)) {
        yield ['EVENT', 'sub', list];
        yield ['EOSE', 'sub'];
      } else {
        yield ['EOSE', 'sub'];
      }
    };
    const { pool } = createPool({ [READ]: readHandler, [WRITE]: fail });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ], outbox: true, timeoutMs: 500 });

    expect(result.events).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
    expect(result.completedRelays).toEqual([READ]);
    expect(result.incompleteRelays).toEqual([WRITE]);
    expect(result.failedRelays).toEqual([WRITE]);
  });

  it('keeps events from a slower relay that answers within the grace period', async () => {
    const event = kind0('1'.repeat(64));
    const slowRelay: RelayHandler = async function* () {
      await new Promise(resolve => setTimeout(resolve, 40));
      yield ['EVENT', 'sub', event];
      yield ['EOSE', 'sub'];
    };
    const { pool } = createPool({ [READ]: eoseEmpty, [READ_TWO]: slowRelay });

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ, READ_TWO], outbox: false, timeoutMs: 2000 });

    expect(result.events).toEqual([event]);
    expect(result.complete).toBe(true);
    expect(result.completedRelays).toEqual([READ, READ_TWO].sort());
  });

  it('keeps the outbox lookup within the overall timeout budget', async () => {
    const readHandler: RelayHandler = async function* (filters) {
      if ((filters[0]?.kinds ?? []).includes(10002)) await new Promise<void>(() => {});
      else yield ['EOSE', 'sub'];
    };
    const { pool } = createPool({ [READ]: readHandler });
    const startedAt = Date.now();

    const result = await fetchProfileEvents(pool, PUBKEY, { readRelays: [READ], outbox: true, timeoutMs: 120 });

    expect(Date.now() - startedAt).toBeLessThan(600);
    expect(result.complete).toBe(false);
    expect(result.failed).toBe(true);
    expect(result.failedRelays).toContain(READ);
  });
});
