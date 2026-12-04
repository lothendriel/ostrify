import { useEffect, useMemo, useRef, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useChatRelays } from '@/hooks/useChatRelays';
import { CHAT_COORDINATE, isChatMessage, readChatReadPoint, writeChatReadPoint } from '@/lib/chat';

/** Checks run on load and then at this interval, only while the tab is visible. */
const CHECK_INTERVAL_MS = 3 * 60_000;
const QUERY_TIMEOUT_MS = 8_000;
/** One more than the badge shows (9+), so a full page means "many". */
const COUNT_LIMIT = 10;

const nowSeconds = () => Math.floor(Date.now() / 1000);

function useTabVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const sync = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  return visible;
}

/**
 * Counts chat messages from others that arrived after this account's read point.
 * The read point moves forward whenever the chat panel is open, and is kept per
 * account on this device so it survives reloads. The first visit starts at zero.
 * Messages hidden by moderators are not counted.
 */
export function useChatUnread(pubkey: string | undefined, active: boolean, hidden: ReadonlyMap<string, unknown>): number {
  const { nostr } = useNostr();
  const relays = useChatRelays();
  const visible = useTabVisible();
  const [unreadIds, setUnreadIds] = useState<ReadonlySet<string>>(() => new Set());
  const wasActive = useRef(false);

  useEffect(() => {
    if (!pubkey) { setUnreadIds(new Set()); return; }

    if (active) {
      // Everything shown while the panel is open counts as read.
      wasActive.current = true;
      if (visible) writeChatReadPoint(pubkey, nowSeconds());
      setUnreadIds(new Set());
      return;
    }

    // Closing the panel marks what was shown as read, so it isn't counted again.
    if (wasActive.current) {
      wasActive.current = false;
      writeChatReadPoint(pubkey, nowSeconds());
    }
    if (readChatReadPoint(pubkey) === undefined) writeChatReadPoint(pubkey, nowSeconds());
    if (!visible) return;

    const controller = new AbortController();
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      const since = readChatReadPoint(pubkey) ?? nowSeconds();
      const results = await Promise.allSettled(relays.map(relay => nostr.relay(relay).query(
        [{ kinds: [1111], '#A': [CHAT_COORDINATE], since, limit: COUNT_LIMIT }],
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(QUERY_TIMEOUT_MS)]) },
      )));
      if (controller.signal.aborted) return;
      const unread = new Set<string>();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const event of result.value) {
          if (event.pubkey !== pubkey && event.created_at > since && isChatMessage(event)) unread.add(event.id);
        }
      }
      setUnreadIds(unread);
    };

    void check();
    const timer = setInterval(() => void check(), CHECK_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [pubkey, active, visible, nostr, relays]);

  return useMemo(() => active ? 0 : [...unreadIds].filter(id => !hidden.has(id)).length, [active, unreadIds, hidden]);
}
