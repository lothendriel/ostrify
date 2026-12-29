import { describe, expect, it } from 'vitest';
import type { NostrEvent, NostrRelayMsg } from '@nostrify/nostrify';

import { OrderedRelayMessages } from './orderedRelayMessages';

const eventMsg = (subId: string, id: string) =>
  ['EVENT', subId, { id, kind: 1, pubkey: 'p', created_at: 1, tags: [], content: '', sig: 's' } as NostrEvent] as NostrRelayMsg;
const eoseMsg = (subId: string) => ['EOSE', subId] as NostrRelayMsg;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('OrderedRelayMessages', () => {
  it('dispatches verified events in arrival order even when checks finish out of order', async () => {
    const verdicts = new Map<string, ReturnType<typeof deferred<boolean>>>();
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      (event) => {
        const verdict = deferred<boolean>();
        verdicts.set(event.id, verdict);
        return verdict.promise;
      },
      (msg) => dispatched.push(`${msg[0]}:${msg[1]}:${msg[0] === 'EVENT' ? msg[2].id : ''}`),
    );

    queue.accept(eventMsg('sub', 'a'));
    queue.accept(eventMsg('sub', 'b'));

    // The second event verifies first, but nothing may overtake the first.
    verdicts.get('b')!.resolve(true);
    await flush();
    expect(dispatched).toEqual([]);

    verdicts.get('a')!.resolve(true);
    await flush();
    expect(dispatched).toEqual(['EVENT:sub:a', 'EVENT:sub:b']);
  });

  it('drops events that fail verification and keeps going', async () => {
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      async (event) => event.id !== 'bad',
      (msg) => dispatched.push(msg[0] === 'EVENT' ? msg[2].id : msg[0]),
    );

    queue.accept(eventMsg('sub', 'bad'));
    queue.accept(eventMsg('sub', 'good'));
    await flush();

    expect(dispatched).toEqual(['good']);
  });

  it('drops an event when its verification rejects', async () => {
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      async () => {
        throw new Error('worker crashed');
      },
      (msg) => dispatched.push(msg[0]),
    );

    queue.accept(eventMsg('sub', 'a'));
    await flush();

    expect(dispatched).toEqual([]);
  });

  it('drops an event when its verification throws synchronously and keeps going', async () => {
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      (event) => {
        if (event.id === 'throws') throw new Error('sync crash');
        return Promise.resolve(true);
      },
      (msg) => dispatched.push(msg[0] === 'EVENT' ? msg[2].id : msg[0]),
    );

    expect(() => queue.accept(eventMsg('sub', 'throws'))).not.toThrow();
    queue.accept(eventMsg('sub', 'good'));
    await flush();

    expect(dispatched).toEqual(['good']);
  });

  it('holds EOSE until the events before it in the same subscription are verified', async () => {
    const verdict = deferred<boolean>();
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      () => verdict.promise,
      (msg) => dispatched.push(msg[0] === 'EVENT' ? `EVENT:${msg[2].id}` : msg[0]),
    );

    queue.accept(eventMsg('sub', 'a'));
    queue.accept(eoseMsg('sub'));
    await flush();
    expect(dispatched).toEqual([]);

    verdict.resolve(true);
    await flush();
    expect(dispatched).toEqual(['EVENT:a', 'EOSE']);
  });

  it('stops dispatching messages for a subscription that was closed', async () => {
    const verdict = deferred<boolean>();
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      () => verdict.promise,
      (msg) => dispatched.push(msg[0] === 'EVENT' ? `EVENT:${msg[2].id}` : msg[0]),
    );

    queue.accept(eventMsg('sub', 'a'));
    queue.forget('sub');
    verdict.resolve(true);
    await flush();
    expect(dispatched).toEqual([]);
  });

  it('does not let one slow subscription hold up another', async () => {
    const slow = deferred<boolean>();
    const dispatched: string[] = [];
    const queue = new OrderedRelayMessages(
      (event) => (event.id === 'slow' ? slow.promise : Promise.resolve(true)),
      (msg) => dispatched.push(msg[0] === 'EVENT' ? `${msg[1]}:${msg[2].id}` : `${msg[1]}:${msg[0]}`),
    );

    queue.accept(eventMsg('one', 'slow'));
    queue.accept(eventMsg('two', 'fast'));
    queue.accept(eoseMsg('two'));
    await flush();

    expect(dispatched).toEqual(['two:fast', 'two:EOSE']);
    slow.resolve(true);
    await flush();
    expect(dispatched).toEqual(['two:fast', 'two:EOSE', 'one:slow']);
  });
});
