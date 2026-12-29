/**
 * Keeps relay messages in arrival order while signature checks run off the main thread.
 *
 * Event signature checks are slow enough (a few milliseconds each, and a busy feed delivers
 * thousands) that running them inline blocks scrolling and rendering. Here every EVENT is sent
 * for checking as soon as it arrives, checks run in parallel, but messages are handed on in the
 * order the relay sent them: an EVENT waits for the events before it, and EOSE waits for every
 * event of its subscription. An event that fails its check is dropped.
 */
import type { NostrEvent, NostrRelayMsg } from '@nostrify/nostrify';

interface PendingMessage {
  msg: NostrRelayMsg;
  /** Only EVENTs have a verdict to wait for. */
  verdict?: Promise<boolean>;
}

export class OrderedRelayMessages {
  private readonly queues = new Map<string, PendingMessage[]>();
  private readonly waiting = new Set<string>();

  constructor(
    private readonly verify: (event: NostrEvent) => Promise<boolean>,
    private readonly dispatch: (msg: NostrRelayMsg) => void,
  ) {}

  /** Take one message from a relay. EVENTs are verified; everything is dispatched in order. */
  accept(msg: NostrRelayMsg): void {
    const subId = msg[1];
    if (typeof subId !== 'string') {
      this.dispatch(msg);
      return;
    }
    let queue = this.queues.get(subId);
    if (!queue) {
      queue = [];
      this.queues.set(subId, queue);
    }
    const entry: PendingMessage = { msg };
    if (msg[0] === 'EVENT') {
      try {
        entry.verdict = this.verify(msg[2]).catch(() => false);
      } catch {
        entry.verdict = Promise.resolve(false);
      }
    }
    queue.push(entry);
    this.drain(subId);
  }

  /** Forget a subscription (the client sent CLOSE); its remaining messages are dropped. */
  forget(subId: string): void {
    this.queues.delete(subId);
  }

  private drain(subId: string): void {
    const queue = this.queues.get(subId);
    if (!queue) return;
    while (queue.length) {
      const head = queue[0];
      if (head.verdict) {
        if (this.waiting.has(subId)) return;
        this.waiting.add(subId);
        void head.verdict.then((ok) => {
          this.waiting.delete(subId);
          const current = this.queues.get(subId);
          if (!current || current[0] !== head) return;
          current.shift();
          if (ok) this.dispatch(head.msg);
          if (current.length) this.drain(subId);
          else this.queues.delete(subId);
        });
        return;
      }
      queue.shift();
      this.dispatch(head.msg);
    }
    this.queues.delete(subId);
  }
}
