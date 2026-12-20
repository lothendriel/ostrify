/** Verifies signed events in a worker so signature checks never block the main thread. */
import { verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';

interface VerifyRequest {
  id: number;
  events: NostrEvent[];
}

self.onmessage = (message: MessageEvent<VerifyRequest>) => {
  const { id, events } = message.data;
  const results = events.map((event) => {
    try {
      return verifyEvent(event);
    } catch {
      return false;
    }
  });
  self.postMessage({ id, results });
};
