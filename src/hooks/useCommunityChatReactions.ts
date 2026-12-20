import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NPool, NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";

/**
 * Delays before a batch of newly seen message ids gets its own reaction subscription. Messages
 * usually arrive in bursts from several relays, so a short wait merges them into one request.
 */
const BATCH_DEBOUNCE_MS = 600;
/**
 * Most simultaneous reaction subscriptions opened per relay. Each batch only queries reactions
 * for the message ids it was opened with. When the cap is reached, the old batches are closed
 * and one fresh batch covers every message currently on screen, so the number of open
 * subscriptions stays bounded during a long session.
 */
const MAX_BATCHES_PER_RELAY = 4;
const RELAY_EOSE_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 5_000;
const MAX_STORED_REACTIONS = 5_000;

function reactionTarget(event: NostrEvent): string | undefined {
  return event.tags.filter(tag => tag[0] === 'e').at(-1)?.[1];
}

interface ReactionBatch {
  ids: Set<string>;
  controller: AbortController;
}

/**
 * Reactions for the messages currently shown in community chat.
 *
 * Unlike re-querying every visible message whenever one arrives, each new group of message ids
 * opens an incremental live subscription covering only those ids. Old batches are closed once
 * none of their messages remain on screen, and the number of batches per relay is capped.
 */
export function useCommunityChatReactions(
  nostr: NPool,
  relays: string[],
  messageIds: readonly string[],
  allowedEmojis: readonly string[],
) {
  const [reactions, setReactions] = useState<NostrEvent[]>([]);
  const idKey = [...new Set(messageIds)].sort().join('|');
  const activeIdsRef = useRef<ReadonlySet<string>>(new Set());
  const allowedEmojisRef = useRef<ReadonlySet<string>>(new Set());
  const syncRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    allowedEmojisRef.current = new Set(allowedEmojis);
  }, [allowedEmojis]);

  useEffect(() => {
    activeIdsRef.current = new Set(idKey ? idKey.split('|') : []);
    syncRef.current?.();
  }, [idKey]);

  useEffect(() => {
    const batches = new Map<string, ReactionBatch[]>();
    const pending = new Set<string>();
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const handleEvent = (event: NostrEvent) => {
      if (event.kind !== 7) return;
      const target = reactionTarget(event);
      if (!target || !activeIdsRef.current.has(target)) return;
      if (!allowedEmojisRef.current.has(event.content)) return;
      if (!verifyEvent(event)) return;
      setReactions(current => {
        if (current.some(item => item.id === event.id)) return current;
        const active = activeIdsRef.current;
        const merged = [...current, event].filter(reaction => {
          const reactionFor = reactionTarget(reaction);
          return !!reactionFor && active.has(reactionFor);
        });
        return merged.length > MAX_STORED_REACTIONS ? merged.slice(-MAX_STORED_REACTIONS) : merged;
      });
    };

    const closeBatch = (relay: string, batch: ReactionBatch) => {
      batch.controller.abort();
      const list = batches.get(relay);
      if (!list) return;
      const index = list.indexOf(batch);
      if (index >= 0) list.splice(index, 1);
      if (!list.length) batches.delete(relay);
    };

    const startBatch = (relay: string, ids: readonly string[]) => {
      const controller = new AbortController();
      const batch: ReactionBatch = { ids: new Set(ids), controller };
      const list = batches.get(relay) ?? [];
      list.push(batch);
      batches.set(relay, list);
      void (async () => {
        while (!controller.signal.aborted && !disposed) {
          const attempt = new AbortController();
          const timer = setTimeout(() => attempt.abort(), RELAY_EOSE_TIMEOUT_MS);
          try {
            for await (const item of nostr.relay(relay).req([{ kinds: [7], '#e': [...ids], limit: 3000 }], { signal: AbortSignal.any([controller.signal, attempt.signal]) })) {
              if (item[0] === 'EOSE') clearTimeout(timer);
              if (item[0] !== 'EVENT') continue;
              handleEvent(item[2]);
            }
          } catch { /* Retry independently if a chat relay disconnects. */ }
          finally { clearTimeout(timer); }
          if (controller.signal.aborted || disposed) break;
          await new Promise<void>(resolve => {
            const retry = setTimeout(done, RETRY_DELAY_MS);
            function done() { clearTimeout(retry); controller.signal.removeEventListener('abort', done); resolve(); }
            controller.signal.addEventListener('abort', done, { once: true });
          });
        }
      })();
    };

    const flushPending = () => {
      debounceTimer = undefined;
      if (disposed) return;
      const active = activeIdsRef.current;
      const ids = [...pending].filter(id => active.has(id));
      pending.clear();
      if (!ids.length) return;
      for (const list of batches.values()) {
        if (list.length >= MAX_BATCHES_PER_RELAY) {
          for (const [relay, existing] of [...batches.entries()]) {
            for (const batch of [...existing]) closeBatch(relay, batch);
          }
          for (const relay of relays) startBatch(relay, [...active]);
          return;
        }
      }
      for (const relay of relays) startBatch(relay, ids);
    };

    const sync = () => {
      if (disposed) return;
      const active = activeIdsRef.current;
      for (const [relay, list] of [...batches.entries()]) {
        for (const batch of [...list]) {
          let stillShown = false;
          for (const id of batch.ids) {
            if (active.has(id)) { stillShown = true; break; }
          }
          if (!stillShown) closeBatch(relay, batch);
        }
      }
      const covered = new Set<string>();
      for (const list of batches.values()) {
        for (const batch of list) for (const id of batch.ids) covered.add(id);
      }
      let added = false;
      for (const id of active) {
        if (!covered.has(id) && !pending.has(id)) {
          pending.add(id);
          added = true;
        }
      }
      for (const id of [...pending]) {
        if (!active.has(id)) pending.delete(id);
      }
      if (!pending.size) {
        if (debounceTimer !== undefined) { clearTimeout(debounceTimer); debounceTimer = undefined; }
        return;
      }
      if (!added && debounceTimer !== undefined) return;
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flushPending, BATCH_DEBOUNCE_MS);
    };

    syncRef.current = sync;
    sync();
    return () => {
      disposed = true;
      if (syncRef.current === sync) syncRef.current = undefined;
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      for (const [relay, list] of [...batches.entries()]) {
        for (const batch of [...list]) closeBatch(relay, batch);
      }
      batches.clear();
    };
  }, [nostr, relays]);

  const addReaction = useCallback((event: NostrEvent) => {
    setReactions(current => {
      if (current.some(item => item.id === event.id)) return current;
      const active = activeIdsRef.current;
      const target = reactionTarget(event);
      const merged = [...current, event].filter(reaction => {
        const reactionFor = reactionTarget(reaction);
        return !!reactionFor && (active.has(reactionFor) || reactionFor === target);
      });
      return merged.length > MAX_STORED_REACTIONS ? merged.slice(-MAX_STORED_REACTIONS) : merged;
    });
  }, []);

  const visibleReactions = useMemo(() => {
    if (!idKey) return [];
    const active = new Set(idKey.split('|'));
    return reactions.filter(reaction => {
      const target = reactionTarget(reaction);
      return !!target && active.has(target);
    });
  }, [reactions, idKey]);

  return { reactions: visibleReactions, addReaction };
}
