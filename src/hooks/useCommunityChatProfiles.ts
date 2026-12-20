import { useEffect, useState } from "react";
import type { NPool, NostrEvent } from "@nostrify/nostrify";
import { NSchema } from "@nostrify/nostrify";
import { isNewerReplaceableEvent } from "@/lib/libraryQuery";
import { sanitizeUrl } from "@/lib/sanitize";

export interface CommunityChatProfile {
  name?: string;
  picture?: string;
}

interface CachedProfile {
  profile: CommunityChatProfile | undefined;
  fetchedAt: number;
}

/** Profiles change rarely; reuse a fetched profile for this long before asking relays again. */
const PROFILE_TTL_MS = 5 * 60_000;
const PROFILE_QUERY_TIMEOUT_MS = 4_000;
const MAX_CACHED_PROFILES = 1_000;

/** Shared across panel mounts so reopening chat does not re-query everyone on screen. */
const profileCache = new Map<string, CachedProfile>();

function pruneCache(now: number): void {
  if (profileCache.size <= MAX_CACHED_PROFILES) return;
  for (const [pubkey, entry] of [...profileCache.entries()]) {
    if (now - entry.fetchedAt >= PROFILE_TTL_MS) profileCache.delete(pubkey);
  }
  if (profileCache.size <= MAX_CACHED_PROFILES) return;
  const oldest = [...profileCache.entries()]
    .sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
    .slice(0, profileCache.size - MAX_CACHED_PROFILES);
  for (const [pubkey] of oldest) profileCache.delete(pubkey);
}

function parseProfile(event: NostrEvent): CommunityChatProfile {
  try {
    const metadata = NSchema.json().pipe(NSchema.metadata()).parse(event.content);
    return { name: metadata.display_name || metadata.name, picture: sanitizeUrl(metadata.picture) };
  } catch {
    return {};
  }
}

/**
 * Kind-0 profiles for the authors currently shown in community chat.
 *
 * Only authors missing from the cache are queried, in one batched request. Adding one new
 * participant therefore fetches that participant rather than everyone on screen again.
 */
export function useCommunityChatProfiles(authors: readonly string[], nostr: NPool): Record<string, CommunityChatProfile> {
  const authorKey = [...new Set(authors)].sort().join('|');
  const [profiles, setProfiles] = useState<Record<string, CommunityChatProfile>>({});

  useEffect(() => {
    const authorList = authorKey ? authorKey.split('|') : [];
    if (!authorList.length) return;
    const now = Date.now();
    const cached: Record<string, CommunityChatProfile> = {};
    const missing: string[] = [];
    for (const pubkey of authorList) {
      const entry = profileCache.get(pubkey);
      if (entry?.profile) cached[pubkey] = entry.profile;
      if (!entry || now - entry.fetchedAt >= PROFILE_TTL_MS) missing.push(pubkey);
    }
    if (Object.keys(cached).length) {
      setProfiles(current => ({ ...current, ...cached }));
    }
    if (!missing.length) return;

    const missingSet = new Set(missing);
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      try {
        const events = await nostr.query(
          [{ kinds: [0], authors: missing, limit: Math.max(100, missing.length * 3) }],
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(PROFILE_QUERY_TIMEOUT_MS)]) },
        );
        if (cancelled) return;
        const latest = new Map<string, NostrEvent>();
        for (const event of events) {
          if (event.kind !== 0 || !missingSet.has(event.pubkey)) continue;
          const prior = latest.get(event.pubkey);
          if (!prior || isNewerReplaceableEvent(event, prior)) latest.set(event.pubkey, event);
        }
        const fetchedAt = Date.now();
        const resolved = new Map<string, CommunityChatProfile | undefined>();
        for (const pubkey of missing) {
          const event = latest.get(pubkey);
          const profile = event ? parseProfile(event) : undefined;
          resolved.set(pubkey, profile);
          profileCache.set(pubkey, { profile, fetchedAt });
        }
        pruneCache(fetchedAt);
        if (cancelled) return;
        setProfiles(current => {
          const next = { ...current };
          for (const [pubkey, profile] of resolved) {
            if (profile) next[pubkey] = profile;
            else delete next[pubkey];
          }
          return next;
        });
      } catch { /* Profiles fall back to generated names; a later author change or reopen retries. */ }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [authorKey, nostr]);

  const visible: Record<string, CommunityChatProfile> = {};
  for (const pubkey of authorKey ? authorKey.split('|') : []) {
    const profile = profiles[pubkey];
    if (profile) visible[pubkey] = profile;
  }
  return visible;
}
