import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { useArtistTracks, useCreditedTracks } from "@/hooks/useArtistTracks";
import { OSTRIFY_RELAY_URL } from "@/lib/appRelays";
import {
  engagementTargets,
  MAX_ENGAGEMENT_TRACKS,
  summarizeEngagement,
  type ArtistEngagement,
} from "@/lib/artistStats";
import type { Track } from "@/lib/music";

/**
 * Reactions and zaps pointing at an artist's most recent tracks, plus zaps sent to their profile.
 *
 * Bounded on purpose: engagement is one relay query per page load, so it covers the newest
 * `MAX_ENGAGEMENT_TRACKS` events rather than an unbounded catalog. `since` narrows the receipts to a
 * window, which the relay applies before the limit, so a busy account's recent zaps are not pushed
 * out of the result by older ones.
 */
export function useArtistEngagement(pubkey: string | undefined, tracks: Track[], since?: number) {
  const { nostr } = useNostr();
  const bounded = useMemo(() => tracks.slice(0, MAX_ENGAGEMENT_TRACKS), [tracks]);
  const targets = useMemo(() => engagementTargets(bounded), [bounded]);
  const eventIds = useMemo(() => [...targets.eventIds], [targets]);
  const coordinates = useMemo(() => [...targets.coordinates.keys()], [targets]);
  const targetKey = `${since ?? "all"}::${eventIds.join("|")}::${coordinates.join("|")}`;

  return useQuery({
    queryKey: ["artist-engagement", pubkey ?? "", targetKey],
    enabled: !!pubkey && eventIds.length > 0,
    // Engagement is cheap to refresh and changes as listeners react. Refetch when the page opens, so a
    // zap made since the last visit shows up without waiting for the cache to expire.
    staleTime: 30_000,
    refetchOnMount: "always",
    queryFn: async ({ signal }): Promise<ArtistEngagement> => {
      const artistPubkey = pubkey as string;
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      // Addressable tracks are zapped and reacted to by `a` address as well as by event id.
      const filters = [
        { kinds: [7, 9735], "#e": eventIds, limit: 1000 },
        ...(coordinates.length ? [{ kinds: [7, 9735], "#a": coordinates, limit: 1000 }] : []),
        { kinds: [9735], "#p": [artistPubkey], limit: 500 },
      ].map(filter => (since ? { ...filter, since } : filter));
      const events = await nostr.query(filters, { signal: timeout });
      return summarizeEngagement(events, targets, artistPubkey);
    },
  });
}

/**
 * Which of an artist's events the Ostrify catalog relay currently returns.
 *
 * Presence means the relay answered with that event, not that it will keep it: relays are free to
 * drop events. A missing id only says this relay did not return it a moment ago.
 */
export function useCatalogPresence(pubkey: string | undefined, tracks: Track[]) {
  const { nostr } = useNostr();
  const kinds = useMemo(
    () => [...new Set(tracks.map(track => track.event?.kind).filter((kind): kind is number => typeof kind === "number"))].sort(),
    [tracks],
  );
  const kindKey = kinds.join(",");

  return useQuery({
    queryKey: ["artist-catalog-presence", pubkey ?? "", kindKey],
    enabled: !!pubkey && kinds.length > 0,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
    queryFn: async ({ signal }): Promise<{ ids: Set<string>; sampledAt: number }> => {
      const events: NostrEvent[] = await nostr
        .relay(OSTRIFY_RELAY_URL)
        .query(kinds.map(kind => ({ kinds: [kind], authors: [pubkey as string], limit: 300 })), { signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
      return { ids: new Set(events.map(event => event.id)), sampledAt: Date.now() };
    },
  });
}

/** Everything the artist dashboard shows: the catalog, its engagement, and catalog relay presence. */
export function useArtistDashboard(pubkey: string | undefined, since?: number) {
  const published = useArtistTracks(pubkey);
  const credited = useCreditedTracks(pubkey);

  const tracks = useMemo(() => {
    const byId = new Map<string, Track>();
    for (const track of [...(published.data ?? []), ...(credited.data ?? [])]) {
      if (!byId.has(track.id)) byId.set(track.id, track);
    }
    return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
  }, [published.data, credited.data]);

  const engagement = useArtistEngagement(pubkey, tracks, since);
  const catalog = useCatalogPresence(pubkey, tracks);

  return {
    tracks,
    engagement,
    catalog,
    /** Both catalog queries settled without a usable result. */
    isLoading: published.isLoading || credited.isLoading,
    isError: published.isError && credited.isError,
    error: published.error ?? credited.error,
    refetch: () => {
      void published.refetch();
      void credited.refetch();
      void engagement.refetch();
      void catalog.refetch();
    },
    isRefetching: published.isFetching || credited.isFetching || engagement.isFetching || catalog.isFetching,
  };
}
