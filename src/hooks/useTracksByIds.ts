import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";
import { isAudiobookTakenDown } from "@/lib/audiobookTakedowns";
import { nostrAudiobookCatalogId } from "@/lib/audiobooks";
import { eventToAudiobookChapter, eventToTrack, type Track } from "@/lib/music";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { isTrackVisibleInOstrify } from "@/lib/musicVisibility";
import { parseN94Stream, parseTunestrStreamEvent } from "@/hooks/useTunestrStreams";
import { fetchWavlakeTrack, wavlakeTrackUrl } from "./useWavlake";
import { fetchFountainTrack, fetchPodcastIndexEpisodes, podcastIndexTrackUrl } from "./usePodcasts";
import { captureDiscoveredAudioEvents } from '@/lib/audioCatalogCapture';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { homeSessionQueryKey } from '@/lib/homeSession';

/** Resolve Nostr event ids and external catalog references, preserving list order. */
/** True for a chapter of an audiobook the moderators removed from Ostrify. */
function isTakenDownChapter(track: Track): boolean {
  return track.kind === "audiobook" && !!track.event && !!track.albumId && isAudiobookTakenDown(nostrAudiobookCatalogId(track.pubkey, track.albumId));
}

/** Most ids in one relay filter. Relays commonly cap filters, so larger lists are split. */
const EVENT_ID_BATCH_SIZE = 100;

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) chunks.push(ids.slice(index, index + size));
  return chunks;
}

/** Stable 64-bit-ish cache key part so large libraries don't create huge query keys. */
function hashTrackIds(ids: string[]): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const id of ids) {
    for (let index = 0; index < id.length; index++) {
      const code = id.charCodeAt(index);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  }
  return `${ids.length}:${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}

export function useTracksByIds(ids: string[] | undefined, enabled = true, additionalRelays: string[] = [], sessionScope?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const key = hashTrackIds(ids ?? []);
  const relayKey = [...new Set(additionalRelays)].sort().join("|");

  return useQuery({
    queryKey: homeSessionQueryKey(
      sessionScope ? `${sessionScope}:${user?.pubkey ?? 'public'}` : undefined,
      ["tracks-by-ids", key, relayKey, user?.pubkey ?? "public"],
    ),
    queryFn: async (c) => {
      if (!ids?.length) return { tracks: [] as Track[], unavailable: 0 };
      const addressRefs = ids.flatMap((id) => {
        const match = id.match(/^(\d+):([0-9a-f]{64}):(.+)$/i);
        return match && [30311, 31337, 36787, 32123, 30440].includes(Number(match[1]))
          ? [{ id, kind: Number(match[1]), pubkey: match[2].toLowerCase(), identifier: match[3] }]
          : [];
      });
      const addressIds = new Set(addressRefs.map(reference => reference.id));
      const eventIds = ids.filter((id) => /^[0-9a-f]{64}$/i.test(id) && !addressIds.has(id));
      const catalogIds = [...new Set(ids.filter((id) => !!wavlakeTrackUrl(id)))];
      const fountainIds = [...new Set(ids.filter((id) => id.startsWith("fountain:episode:id:")))];
      const podcastIndexIds = [...new Set(ids.filter((id) => !!podcastIndexTrackUrl(id)))];
      const directTuneStrIds = ids.filter(id => /^tunestr:[0-9a-f]{64}:.+/i.test(id));
      const directTuneStrEventIds = directTuneStrIds.flatMap(id => {
        const match = /^tunestr:([0-9a-f]{64}):(.+)$/i.exec(id);
        return match ? [`${match[1].toLowerCase()}:${match[2]}`] : [];
      });
      const uniqueEventIds = [...new Set([...eventIds, ...directTuneStrEventIds])];
      const byId = new Map<string, Track>();
      const queryRelays = async (filters: Parameters<typeof nostr.query>[0]) => {
        const signal = AbortSignal.any([c.signal, AbortSignal.timeout(12000)]);
        const queries = [
          nostr.query(filters, { signal }),
          ...additionalRelays.map(relay => nostr.relay(relay).query(filters, { signal })),
          nostr.relay(OSTRIFY_RELAY_URL).query(
            filters.map(filter => ({ ...filter, ...(filter.ids ? {} : { kinds: filter.kinds ? [...filter.kinds, 54] : [54] }) })),
            { signal },
          ).catch(() => []),
        ];
        const results = await Promise.allSettled(queries);
        return results.flatMap(result => result.status === "fulfilled" ? result.value : []);
      };
      const eventsPromise = uniqueEventIds.length
        ? queryRelays(chunkIds(uniqueEventIds, EVENT_ID_BATCH_SIZE).map(ids => ({ ids })))
        : Promise.resolve([]);
      const addressGroups = new Map<string, { kind: number; pubkey: string; identifiers: Set<string> }>();
      for (const reference of addressRefs) {
        const groupKey = `${reference.kind}:${reference.pubkey}`;
        const group = addressGroups.get(groupKey) ?? { kind: reference.kind, pubkey: reference.pubkey, identifiers: new Set<string>() };
        group.identifiers.add(reference.identifier);
        addressGroups.set(groupKey, group);
      }
      const addressEventsPromise = Promise.all([...addressGroups.values()].map(group => queryRelays(
        [{ kinds: [group.kind], authors: [group.pubkey], '#d': [...group.identifiers], limit: group.identifiers.size }],
      ))).then(results => results.flat());
      const externalPromises = Promise.all(fountainIds.map((id) => fetchFountainTrack(
        id, AbortSignal.any([c.signal, AbortSignal.timeout(12000)]),
      ).catch(() => null)));
      // Resolve Wavlake tracks with a bounded number of requests in flight. Running them one batch at a
      // time made a long list take a full round-trip per batch; this keeps the request rate capped
      // while letting the whole list finish in roughly the time of its slowest group.
      const WAVLAKE_CONCURRENCY = 8;
      let nextCatalog = 0;
      const resolveCatalog = async () => {
        while (nextCatalog < catalogIds.length) {
          if (c.signal.aborted) throw c.signal.reason;
          const id = catalogIds[nextCatalog++];
          const track = await fetchWavlakeTrack(
            id.slice('wavlake:'.length), AbortSignal.any([c.signal, AbortSignal.timeout(12000)]),
          ).catch(() => null);
          if (track) byId.set(track.id.toLowerCase(), track);
        }
      };
      await Promise.all(Array.from({ length: Math.min(WAVLAKE_CONCURRENCY, catalogIds.length) }, resolveCatalog));
      if (c.signal.aborted) throw c.signal.reason;
      if (c.signal.aborted) throw c.signal.reason;
      for (const track of await externalPromises) if (track) byId.set(track.id.toLowerCase(), track);
      for (const id of podcastIndexIds) {
        const episodeId = Number(id.slice("podcast-index:episode:id:".length));
        if (!Number.isInteger(episodeId) || episodeId < 1) continue;
        const track = await fetchPodcastIndexEpisodes(episodeId, AbortSignal.any([c.signal, AbortSignal.timeout(12000)])).catch(() => null);
        if (track) byId.set(track.id.toLowerCase(), track);
      }
      const nostrEvents = [...new Map([...await eventsPromise, ...await addressEventsPromise].map(event => [event.id, event])).values()];
      captureDiscoveredAudioEvents(nostr, nostrEvents, user?.pubkey);
      for (const event of nostrEvents) {
        const track = event.kind === 1053
          ? parseN94Stream(event)?.track
          : event.kind === 30311
            ? parseTunestrStreamEvent(event)?.track
            : eventToTrack(event) ?? eventToAudiobookChapter(event);
        if (!track) continue;
        track.eventKind = event.kind;
        byId.set(event.id.toLowerCase(), track);
        if (event.kind === 1053) byId.set(`tunestr:n94:${event.id}`.toLowerCase(), track);
        const addressIdentifier = event.tags.find(([name]) => name === 'd')?.[1];
        if (event.kind === 30311 && addressIdentifier) {
          byId.set(`tunestr:${event.pubkey.toLowerCase()}:${addressIdentifier}`.toLowerCase(), track);
          byId.set(`30311:${event.pubkey.toLowerCase()}:${addressIdentifier}`.toLowerCase(), track);
        }
        if ([30311, 31337, 36787, 32123, 30440].includes(event.kind)) {
          const identifier = event.tags.find(([name]) => name === 'd')?.[1];
          if (identifier) byId.set(`${event.kind}:${event.pubkey.toLowerCase()}:${identifier}`, track);
          if (identifier) byId.set(`${event.pubkey.toLowerCase()}:${identifier}`, track);
        }
      }
      const tracks = ids.map((id) => byId.get(id.toLowerCase()) ?? byId.get(id)).filter((t): t is Track => !!t && ((t.kind !== "music" && !(t.kind === "audiobook" && t.event)) || isTrackVisibleInOstrify(t, user?.pubkey)) && !isTakenDownChapter(t));
      return { tracks, unavailable: ids.length - tracks.length };
    },
    enabled: enabled && !!ids?.length,
    staleTime: sessionScope ? Infinity : 0,
    refetchOnMount: sessionScope ? false : true,
    refetchOnWindowFocus: sessionScope ? false : undefined,
  });
}
