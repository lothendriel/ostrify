import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useNostr } from "@nostrify/react";
import { useQueryClient } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
import { nextLibraryTimestamp, queryLibraryEventsSafe } from "@/lib/libraryQuery";
import {
  PARTY_ROOM_SYNC_KIND,
  PARTY_ROOM_SYNC_TAG,
  mergeRecords,
  parsePartyRoomDTag,
  parsePartyRoomSyncRecord,
  planLocalRooms,
  recordsFromLocal,
  recordsToPublish,
  type PartyRoomSyncRecord,
} from "@/lib/partyRoomSync";
import {
  readDeletedRooms,
  readHostedRooms,
  readJoinedRooms,
  readPartyRoomSyncMeta,
  replaceDeletedRooms,
  replaceHostedRooms,
  replaceJoinedRooms,
  subscribePartyRoomLocalChanges,
  writePartyRoomSyncMeta,
} from "@/hooks/useListeningRooms";

/** A burst of room edits is encrypted and published once, after the last one settles. */
const LOCAL_EDIT_SYNC_DELAY_MS = 1800;
/** Records this device already decrypted, so a signer is not asked again for an unchanged event. */
const syncCacheKey = (pubkey: string) => `ostrify:party-room-sync-cache-v1:${pubkey}`;

type SyncState = { status: "local" | "syncing" | "synced" | "error"; message?: string };

interface CachedRecord {
  eventId: string;
  record: PartyRoomSyncRecord;
}

function readCache(pubkey: string): Record<string, CachedRecord> {
  try {
    const parsed = JSON.parse(localStorage.getItem(syncCacheKey(pubkey)) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const cache: Record<string, CachedRecord> = {};
    for (const [dTag, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!parsePartyRoomDTag(dTag) || !value || typeof value !== "object") continue;
      const entry = value as Partial<CachedRecord>;
      if (typeof entry.eventId === "string" && entry.record) cache[dTag] = { eventId: entry.eventId, record: entry.record };
    }
    return cache;
  } catch {
    return {};
  }
}

function writeCache(pubkey: string, cache: Record<string, CachedRecord>): void {
  try {
    localStorage.setItem(syncCacheKey(pubkey), JSON.stringify(cache));
  } catch {
    // Storage unavailable: the next sync decrypts the remote records once more.
  }
}

function eventDTag(event: NostrEvent): string | null {
  const tag = event.tags.find(item => item[0] === "d");
  return tag?.[1] && parsePartyRoomDTag(tag[1]) ? tag[1] : null;
}

function useCoordinator() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const [state, setState] = useState<SyncState>({ status: "local" });
  const [retry, setRetry] = useState(0);

  const excluded = new Set([...config.excludedUserRelays.read, ...config.excludedUserRelays.write].map(normalizeRelayAddress));
  const writeRelays = [...new Set(config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url))].sort();
  const relays = [...new Set([...writeRelays, ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", "write", config.excludedUserRelays, "both")])].sort();
  const relayKey = relays.join("|");
  const writeKey = writeRelays.join("|");

  const activeIdentity = useRef(user?.pubkey);
  useEffect(() => { activeIdentity.current = user?.pubkey; }, [user?.pubkey]);
  const latest = useRef({ user, nostr });
  useEffect(() => { latest.current = { user, nostr }; }, [user, nostr]);

  const requestSync = useCallback(() => setRetry(value => value + 1), []);

  useEffect(() => {
    if (!user?.pubkey) return;
    const pubkey = user.pubkey;
    if (!user.signer.nip44) {
      setState({ status: "error", message: "Your signer needs NIP-44 encryption to sync party rooms privately." });
      return;
    }
    if (!writeKey) {
      setState({ status: "error", message: "Enable a write relay in Settings to sync party rooms." });
      return;
    }
    setState({ status: "syncing" });
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      void (async () => {
        try {
          const { user: current, nostr: pool } = latest.current;
          if (!current || current.pubkey !== pubkey || !current.signer.nip44) throw new Error("The active signer changed. Please retry.");
          const signer = current.signer;
          const nip44 = signer.nip44;
          if (!nip44) throw new Error("Your signer needs NIP-44 encryption to sync party rooms privately.");

          const result = await queryLibraryEventsSafe(
            pool,
            relayKey.split("|").filter(Boolean),
            [{ kinds: [PARTY_ROOM_SYNC_KIND], authors: [pubkey], "#t": [PARTY_ROOM_SYNC_TAG], limit: 500 }],
            AbortSignal.timeout(8000),
          );
          if (cancelled || activeIdentity.current !== pubkey) return;

          // One event per room: keep the newest event the relays returned for each room.
          const newestEvent = new Map<string, NostrEvent>();
          for (const event of result.events) {
            if (event.pubkey !== pubkey) continue;
            const dTag = eventDTag(event);
            if (!dTag) continue;
            const previous = newestEvent.get(dTag);
            if (!previous || event.created_at > previous.created_at) newestEvent.set(dTag, event);
          }

          const cache = readCache(pubkey);
          let cacheChanged = false;
          const remoteEntries: Array<[string, PartyRoomSyncRecord]> = [];
          for (const [dTag, event] of newestEvent) {
            const cached = cache[dTag];
            if (cached && cached.eventId === event.id) {
              remoteEntries.push([dTag, cached.record]);
              continue;
            }
            let record: PartyRoomSyncRecord | null = null;
            try {
              record = parsePartyRoomSyncRecord(await nip44.decrypt(pubkey, event.content));
            } catch {
              record = null;
            }
            if (cancelled || activeIdentity.current !== pubkey) return;
            if (!record) continue;
            cache[dTag] = { eventId: event.id, record };
            cacheChanged = true;
            remoteEntries.push([dTag, record]);
          }
          const remote = mergeRecords(remoteEntries);

          const meta = readPartyRoomSyncMeta(pubkey);
          const localState = {
            joined: readJoinedRooms(pubkey),
            hosted: readHostedRooms(pubkey),
            deleted: readDeletedRooms(pubkey),
          };
          const local = recordsFromLocal({ ...localState, meta });
          const merged = mergeRecords([...remote, ...local]);

          // Anything newer than this device's last known state came from the other device.
          let changed = false;
          const nextMeta: Record<string, number> = { ...meta };
          for (const [dTag, record] of merged) {
            if (record.updatedAt > (meta[dTag] ?? 0)) changed = true;
            nextMeta[dTag] = Math.max(meta[dTag] ?? 0, record.updatedAt);
          }
          if (changed) {
            const plan = planLocalRooms(merged, pubkey, localState);
            replaceJoinedRooms(pubkey, plan.joined);
            replaceHostedRooms(pubkey, plan.hosted);
            replaceDeletedRooms(pubkey, plan.deleted);
            void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] });
          }
          writePartyRoomSyncMeta(pubkey, nextMeta);

          // Publish rooms the other devices do not have yet, or have an older copy of.
          const targets = writeKey.split("|").filter(Boolean);
          for (const { dTag, record } of recordsToPublish(local, remote)) {
            if (cancelled || activeIdentity.current !== pubkey) return;
            const content = await nip44.encrypt(pubkey, JSON.stringify(record));
            const created_at = await nextLibraryTimestamp(newestEvent.get(dTag)?.created_at ?? 0);
            if (cancelled || activeIdentity.current !== pubkey) return;
            const event = await signer.signEvent({
              kind: PARTY_ROOM_SYNC_KIND,
              content,
              created_at,
              tags: [["d", dTag], ["t", PARTY_ROOM_SYNC_TAG], ["alt", "Encrypted Ostrify party room"]],
            });
            if (event.pubkey !== pubkey) throw new Error("The signer returned a different account. Nothing was published.");
            const outcomes = await Promise.allSettled(targets.map(relay => pool.relay(relay).event(event, { signal: AbortSignal.timeout(5000) })));
            if (outcomes.some(outcome => outcome.status === "fulfilled")) {
              cache[dTag] = { eventId: event.id, record };
              cacheChanged = true;
            }
          }
          if (cacheChanged) writeCache(pubkey, cache);
          if (!cancelled && activeIdentity.current === pubkey) setState({ status: "synced" });
        } catch (error) {
          if (!cancelled && activeIdentity.current === pubkey) {
            setState({ status: "error", message: error instanceof Error ? error.message : "Could not sync party rooms." });
          }
        }
      })();
    }, 400);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [user?.pubkey, user?.signer, relayKey, writeKey, retry, queryClient]);

  // Local changes request a fresh read before writing, once a burst of edits has settled.
  useEffect(() => {
    if (!user?.pubkey) return;
    let timer: number | null = null;
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        requestSync();
      }, LOCAL_EDIT_SYNC_DELAY_MS);
    };
    const unsubscribe = subscribePartyRoomLocalChanges(schedule);
    window.addEventListener("focus", schedule);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", schedule);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [user?.pubkey, requestSync]);

  return { ...state, isSignedIn: !!user, requestSync };
}

const PartyRoomSyncContext = createContext<ReturnType<typeof useCoordinator> | null>(null);
export function PartyRoomSyncProvider({ children }: { children: ReactNode }) {
  const sync = useCoordinator();
  return createElement(PartyRoomSyncContext.Provider, { value: sync }, children);
}
export function usePartyRoomSync() {
  return useContext(PartyRoomSyncContext);
}
