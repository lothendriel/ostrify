import { useInfiniteQuery, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NPool, NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { outboxRelaysForAuthors } from '@/lib/outboxRelays';
import { sanitizeUrl } from '@/lib/sanitize';
import { TUNESTR_PUBKEY, TUNESTR_STREAM_HOST_PUBKEY } from '@/lib/sources';
import { getUserRelayUrls, normalizeRelayAddress, OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { isOriginalSoundTitle, type Track } from '@/lib/music';
import { captureDiscoveredAudioEvents } from '@/lib/audioCatalogCapture';
import { isNewerReplaceableEvent, reconcileLibraryEvent } from '@/lib/libraryQuery';

const STREAM_PUBKEYS = [TUNESTR_PUBKEY, TUNESTR_STREAM_HOST_PUBKEY];
// Match TuneStr's stream page topic filters (tags are case-sensitive at relays).
// English and German music labels ("Musik") used by some stream publishers, plus the
// "radio" topic used by internet-radio streams (e.g. Glass Radio on zap.stream),
// and zap.stream's internal "igdb:internal:music" auto-tag (e.g. Punk Christmas Music).
// Relay #t matching is case-sensitive, so the exact lowercase string is required here.
const MUSIC_TAGS = ['music', 'Music', 'MUSIC', 'musik', 'Musik', 'MUSIK', 'radio', 'Radio', 'RADIO', 'igdb:internal:music'];
const MUSIC_LABELS = new Set(['music', 'musik', 'radio', 'igdb:internal:music']);

function isMusicLabel(value: string | undefined): boolean {
  return !!value && MUSIC_LABELS.has(value.trim().toLowerCase());
}
// TuneStr's own profile advertises Lightning Relay and nostr.land; Fountain is
// also a default stream relay in TuneStr's upstream client.
export const TUNESTR_RELAYS = [
  'wss://relay.fountain.fm/',
  'wss://lightningrelay.com/',
  'wss://nostr.land/',
  'wss://relay.nostrplebs.com/',
  'wss://relay.divine.video/',
  'wss://relay.grunq.com/',
];
// Default NIP-53 stream relays used by zap.stream. Merged into the same de-duplicated
// relay list as the user's read relays, so a relay they already use is queried once.
export const ZAP_STREAM_RELAYS = [
  'wss://relay.snort.social/',
  'wss://nos.lol/',
  'wss://relay.damus.io/',
  'wss://nostr.wine/',
  'wss://relay.primal.net/',
];
// Per-relay wait. Slow relays are skipped after this, so results from faster relays appear sooner.
const RELAY_TIMEOUT_MS = 5000;
const PAGE_SIZE = 200;
const RECORDING_RECENT_WINDOW_SECONDS = 7 * 24 * 60 * 60;

export interface TunestrStream {
  id: string;
  title: string;
  summary?: string;
  image?: string;
  thumbnailSourceUrl?: string;
  url: string;
  externalUrl: string;
  createdAt: number;
  status: string;
  isLive: boolean;
  format: 'nip53' | 'n94';
  /** TuneStr-published streams vs. streams from other NIP-53 hosts. */
  origin: 'tunestr' | 'other';
  event?: NostrEvent;
  variant?: string;
  track: Track;
}

function tagValue(event: { tags: string[][] }, name: string): string | undefined {
  return event.tags.find(([key]) => key === name)?.[1];
}

function streamCoordinate(event: NostrEvent): string | undefined {
  const d = tagValue(event, 'd');
  return event.kind === 30311 && /^[0-9a-f]{64}$/.test(event.pubkey) && d ? `${event.pubkey}:${d}` : undefined;
}

/** Select addressable revisions before parsing, including non-playable replacements, for one stream list. */
export function mergeTunestrPages(pages: { streams: TunestrStream[]; revisions: NostrEvent[] }[], scope: StreamScope = 'music'): TunestrStream[] {
  const revisions = new Map<string, NostrEvent>();
  const n94 = new Map<string, TunestrStream>();
  for (const page of pages) {
    for (const stream of page.streams) if (stream.format === 'n94') n94.set(stream.id, stream);
    for (const event of page.revisions) {
      const coordinate = streamCoordinate(event);
      if (!coordinate) continue;
      const previous = revisions.get(coordinate);
      if (!previous || isNewerReplaceableEvent(event, previous)) revisions.set(coordinate, event);
    }
  }
  const streams = [...revisions.values()].flatMap(event => {
    const stream = parseStreamForScope(event, scope);
    return stream ? [stream] : [];
  });
  return [...n94.values(), ...streams].sort((a, b) => b.createdAt - a.createdAt);
}

/** Any well-formed N94 live announcement (kind 1053), whatever its topic or publisher. */
export function parseN94StreamEvent(event: NostrEvent): TunestrStream | null {
  if (event.kind !== 1053) return null;
  const hashtags = event.tags.flatMap(([name, value]) => name === 't' && value ? [value.toLowerCase()] : []);

  const title = tagValue(event, 'title')?.trim();
  if (!title || isOriginalSoundTitle(title)) return null;
  const variants = event.tags.flatMap(([name, ...parts]) => {
    if (name !== 'variant') return [];
    const values = parts.flatMap(part => {
      const separator = part.indexOf(' ');
      return separator > 0 ? [[part.slice(0, separator), part.slice(separator + 1)]] : [];
    });
    const mime = values.find(([key]) => key === 'm')?.[1]?.toLowerCase();
    const variant = values.find(([key]) => key === 'd')?.[1];
    return variant && mime === 'video/mp2t' ? [variant] : [];
  });
  const variant = variants[0];
  if (!variant) return null;

  const identifier = nip19.neventEncode({ id: event.id, author: event.pubkey, kind: event.kind });
  const image = sanitizeUrl(tagValue(event, 'image'));
  const summary = tagValue(event, 'summary');
  const track: Track = {
    id: event.id,
    event,
    source: 'tunestr',
    url: `nostr:${identifier}`,
    title,
    artist: isMusicStreamEvent(event) ? 'TuneStr live stream' : 'Nostr stream',
    image,
    mimeType: 'video/mp4',
    pubkey: event.pubkey,
    kind: 'music',
    topics: hashtags,
    createdAt: event.created_at,
  };
  return {
    id: `tunestr:n94:${event.id}`,
    title,
    summary,
    image,
    url: `nostr:${identifier}`,
    externalUrl: `https://tunestr.io/${identifier}`,
    createdAt: event.created_at,
    status: 'live',
    isLive: true,
    format: 'n94',
    origin: 'tunestr',
    event,
    variant,
    track,
  };
}

/** Streams published by TuneStr's own accounts or client, as opposed to other NIP-53 hosts. */
export function isTuneStrStreamEvent(event: NostrEvent): boolean {
  const client = event.tags.find(([name]) => name === 'client')?.[1]?.toLowerCase();
  const mentionsTuneStr = event.tags.some(([name, value]) => name === 'p' && STREAM_PUBKEYS.includes(value));
  return STREAM_PUBKEYS.includes(event.pubkey) || !!client?.includes('tunestr') || mentionsTuneStr;
}

/** Which saved-streams list a stream track belongs to. Non-stream tracks return undefined. */
export function streamCollectionFor(track: Track): 'tunestr' | 'other-streams' | undefined {
  if (track.source !== 'tunestr' || !track.event) return undefined;
  if (track.event.kind !== 30311 && track.event.kind !== 1053) return undefined;
  return isTuneStrStreamEvent(track.event) ? 'tunestr' : 'other-streams';
}

/** Exported for tests: whether a stream tag or category marks it as music. */
export function isMusicStreamLabel(value: string | undefined): boolean {
  return isMusicLabel(value);
}

/** The two stream lists on the Music page. Together they cover every well-formed stream, and never overlap. */
export type StreamScope = 'music' | 'other';

/**
 * Whether a stream is music, and so belongs to Music Streams rather than Other Streams: it carries
 * a music topic or category, or it was published through TuneStr (by one of its accounts or its
 * client, or mentioning it), even when it has no topic tag at all.
 */
export function isMusicStreamEvent(event: NostrEvent): boolean {
  const taggedMusic = event.tags.some(([name, value]) => (name === 't' || name === 'category') && isMusicLabel(value));
  return taggedMusic || isTuneStrStreamEvent(event);
}

/** Any well-formed NIP-53 live or recorded stream (kind 30311), whatever its topic or publisher. */
export function parseNip53StreamEvent(event: NostrEvent): TunestrStream | null {
  if (event.kind !== 30311) return null;

  const d = tagValue(event, 'd');
  const streamingUrl = sanitizeUrl(tagValue(event, 'streaming'));
  const recordingUrl = sanitizeUrl(tagValue(event, 'recording'));
  const eventStatus = (tagValue(event, 'status') ?? 'unknown').trim().toLowerCase();
  const title = tagValue(event, 'title')?.trim();
  if (!d || !title || isOriginalSoundTitle(title) || !['live', 'ended'].includes(eventStatus)) return null;

  const isLive = eventStatus === 'live';
  const sourceUrl = isLive ? streamingUrl : recordingUrl || streamingUrl;
  const url = sourceUrl;
  if (!url || !sourceUrl) return null;

  const summary = tagValue(event, 'summary');
  const image = sanitizeUrl(tagValue(event, 'image'));
  const thumbnailSourceUrl = streamingUrl ?? recordingUrl;
  const durationTag = tagValue(event, 'duration') ?? tagValue(event, 'duration_seconds');
  const duration = durationTag ? Number(durationTag) : undefined;
  const status = isLive ? 'live' : 'ended';
  const track: Track = {
    id: event.id,
    event: event as Track['event'],
    source: 'tunestr',
    url,
    title,
    artist: isMusicStreamEvent(event) ? 'TuneStr live stream' : 'Nostr stream',
    image,
    mimeType: 'video/mp4',
    pubkey: event.pubkey,
    duration: duration && Number.isFinite(duration) && duration > 0 ? duration : undefined,
    kind: 'music',
    topics: event.tags.filter(([name]) => name === 't').map(([, value]) => value.toLowerCase()),
    createdAt: event.created_at,
  };
  return { id: `tunestr:${event.pubkey}:${d}`, title, summary, image, thumbnailSourceUrl, url, externalUrl: sourceUrl, createdAt: event.created_at, status, isLive, format: 'nip53', origin: isTuneStrStreamEvent(event) ? 'tunestr' : 'other', event, track };
}

/** A kind 30311 stream that belongs to the Music Streams list. */
export function parseTunestrStreamEvent(event: NostrEvent): TunestrStream | null {
  const stream = parseNip53StreamEvent(event);
  return stream && isMusicStreamEvent(event) ? stream : null;
}

/** A kind 1053 announcement that belongs to the Music Streams list. */
export function parseN94Stream(event: NostrEvent): TunestrStream | null {
  const stream = parseN94StreamEvent(event);
  return stream && isMusicStreamEvent(event) ? stream : null;
}

/** Any well-formed stream event of either kind, whatever its topic or publisher. */
export function parseStreamEvent(event: NostrEvent): TunestrStream | null {
  return event.kind === 1053 ? parseN94StreamEvent(event) : event.kind === 30311 ? parseNip53StreamEvent(event) : null;
}

/** A well-formed stream that belongs to the given list: the music ones, or all the others. */
export function parseStreamForScope(event: NostrEvent, scope: StreamScope): TunestrStream | null {
  const stream = parseStreamEvent(event);
  if (!stream) return null;
  return isMusicStreamEvent(event) === (scope === 'music') ? stream : null;
}

function useTunestrRelayUrls(): string[] {
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const urls = [
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelays),
    ...TUNESTR_RELAYS,
    ...ZAP_STREAM_RELAYS,
  ];
  const unique = new Map<string, string>();
  for (const url of urls) {
    const normalized = normalizeRelayAddress(url);
    if (normalized !== normalizeRelayAddress(OSTRIFY_RELAY_URL) && !unique.has(normalized)) unique.set(normalized, url);
  }
  return [...unique.values()].sort();
}

const LIVE_READ_TIMEOUT_MS = RELAY_TIMEOUT_MS;
const LIVE_WINDOW_SECONDS = 24 * 60 * 60;
const LIVE_STALE_SECONDS = 60 * 60;

type LiveRelayResult = { events: NostrEvent[]; complete: boolean };

/** Keep useful events even when a relay disconnects or never sends EOSE. */
async function readLiveRelay(nostr: NPool, relay: string, filters: NostrFilter[], signal: AbortSignal): Promise<LiveRelayResult> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), LIVE_READ_TIMEOUT_MS);
  const events: NostrEvent[] = [];
  let complete = false;
  try {
    for await (const message of nostr.relay(relay).req(filters, { signal: AbortSignal.any([signal, controller.signal]) })) {
      if (message[0] === 'EVENT') events.push(message[2]);
      else if (message[0] === 'EOSE') { complete = true; break; }
      if (events.length >= 1000) break;
    }
  } catch {
    // Partial events are still useful and coverage is reported separately.
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
  if (signal.aborted) throw signal.reason;
  return { events, complete };
}

/** Extra relays added from live stream `relays` hints. Bounded so one stream cannot fan out widely. */
const MAX_HINTED_RELAYS = 8;

/** Relay URLs a live stream of one list advertises in its `relays` tag, filtered to new, valid wss endpoints. */
export function relayHintsFromStreams(events: NostrEvent[], knownRelays: string[], excluded: string[] = [], scope: StreamScope = 'music'): string[] {
  const known = new Set([...knownRelays, ...excluded].map(normalizeRelayAddress));
  const hints = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== 30311 || !parseStreamForScope(event, scope)) continue;
    for (const [name, ...values] of event.tags) {
      if (name !== 'relays') continue;
      for (const value of values) {
        const url = value.trim();
        if (!/^wss:\/\/[^\s/]+/i.test(url)) continue;
        const normalized = normalizeRelayAddress(url);
        if (known.has(normalized) || hints.has(normalized)) continue;
        hints.set(normalized, url);
      }
    }
  }
  return [...hints.values()].slice(0, MAX_HINTED_RELAYS);
}

/** One relay's live-stream read, with partial results kept when it times out or disconnects. */
function liveRelayQuery(nostr: NPool, client: QueryClient, relay: string, enabled: boolean) {
  return {
    queryKey: ['tunestr-live-relay', relay],
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: false,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<LiveRelayResult> => {
      const since = Math.floor(Date.now() / 1000) - LIVE_WINDOW_SECONDS;
      // Ask for live events separately from the much larger recording catalog.
      // A status-only filter also finds music publishers that omit topic tags, and
      // every other topic, which the Other Streams list keeps. The last filter does
      // the same for kind 1053 announcements, which carry no status tag.
      const filters: NostrFilter[] = [
        { kinds: [30311], '#status': ['live'], since, limit: PAGE_SIZE },
        { kinds: [30311], '#t': MUSIC_TAGS, since, limit: PAGE_SIZE },
        { kinds: [30311], authors: STREAM_PUBKEYS, since, limit: PAGE_SIZE },
        { kinds: [30311], '#p': STREAM_PUBKEYS, since, limit: PAGE_SIZE },
        { kinds: [1053], '#t': MUSIC_TAGS, since, limit: PAGE_SIZE },
        { kinds: [1053], authors: STREAM_PUBKEYS, since, limit: PAGE_SIZE },
        { kinds: [1053], '#p': STREAM_PUBKEYS, since, limit: PAGE_SIZE },
        { kinds: [1053], since, limit: PAGE_SIZE },
      ];
      const found = await readLiveRelay(nostr, relay, filters, signal);
      const prior = client.getQueryData<LiveRelayResult>(['tunestr-live-relay', relay]);
      // Retain bounded results from an interrupted relay until it recovers.
      const previous = !found.complete ? prior?.events ?? [] : [];
      return { events: [...new Map([...previous, ...found.events].map(event => [event.id, event])).values()].filter(event => event.created_at >= since).slice(-2000), complete: found.complete };
    },
  };
}

/**
 * Resolve one stream by event id, for links that reference a specific stream such as a listening
 * status. Queries the same relays as discovery, so a stream found there resolves here too.
 */
export function useTunestrStreamById(id: string | undefined, enabled = true) {
  const { nostr } = useNostr();
  const relays = useTunestrRelayUrls();
  const relayKey = relays.join('|');
  const valid = !!id && /^[0-9a-f]{64}$/i.test(id);

  return useQuery({
    queryKey: ['tunestr-stream-by-id', valid ? id!.toLowerCase() : '', relayKey],
    enabled: enabled && valid && relays.length > 0,
    retry: false,
    staleTime: 60 * 1000,
    queryFn: async ({ signal }): Promise<TunestrStream | null> => {
      const filters = [{ ids: [id!.toLowerCase()] }];
      const responses = await Promise.all(relays.map(async relay => {
        try {
          return await nostr.relay(relay).query(filters, { signal: AbortSignal.any([signal, AbortSignal.timeout(RELAY_TIMEOUT_MS)]) });
        } catch (error) {
          if (signal.aborted) throw error;
          return [];
        }
      }));
      const newest = responses.flat()
        .filter(event => event.kind === 30311 || event.kind === 1053)
        .sort((a, b) => b.created_at - a.created_at);
      for (const event of newest) {
        const stream = parseStreamEvent(event);
        if (stream) return stream;
      }
      return null;
    },
  });
}

/** Live discovery is independent of the paginated recording feed. Both lists read the same live events and keep different ones. */
export function useTunestrLiveStreams(enabled = true, scope: StreamScope = 'music') {
  const { nostr } = useNostr();
  const client = useQueryClient();
  const baseRelays = useTunestrRelayUrls();
  const baseResults = useQueries({ queries: baseRelays.map(relay => liveRelayQuery(nostr, client, relay, enabled)) });
  // Stage 2: follow `relays` hints from live streams found on the base relays.
  const hintedRelays = relayHintsFromStreams(baseResults.flatMap(result => result.data?.events ?? []), baseRelays, [OSTRIFY_RELAY_URL], scope);
  const hintedResults = useQueries({ queries: hintedRelays.map(relay => liveRelayQuery(nostr, client, relay, enabled)) });
  const relays = [...baseRelays, ...hintedRelays];
  const results = [...baseResults, ...hintedResults];
  const coordinates = new Map<string, { pubkey: string; d: string }>();
  for (const result of results) for (const event of result.data?.events ?? []) {
    const key = streamCoordinate(event);
    const d = tagValue(event, 'd');
    if (key && d && tagValue(event, 'status')?.toLowerCase() === 'live' && parseStreamForScope(event, scope)) coordinates.set(key, { pubkey: event.pubkey, d });
  }
  const byAuthor = new Map<string, string[]>();
  for (const { pubkey, d } of coordinates.values()) byAuthor.set(pubkey, [...(byAuthor.get(pubkey) ?? []), d]);
  const authors = [...byAuthor.entries()];
  const revisionFilters: NostrFilter[] = authors.slice(0, 250).map(([pubkey, identifiers]) => ({ kinds: [30311], authors: [pubkey], '#d': identifiers, limit: Math.max(20, identifiers.length * 10) }));
  const revisionKey = authors.slice(0, 250).map(([pubkey, identifiers]) => `${pubkey}:${identifiers.sort().join(',')}`).sort().join('|');
  const discoveryFetching = results.some(result => result.isFetching);
  const checks = useQueries({
    queries: relays.map(relay => ({
      queryKey: ['tunestr-live-revisions', relay, revisionKey],
      enabled: enabled && revisionFilters.length > 0 && !discoveryFetching,
      staleTime: 30_000,
      refetchInterval: 60_000,
      refetchIntervalInBackground: false,
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) => readLiveRelay(nostr, relay, revisionFilters, signal),
    })),
  });
  // Stage 2: publishers often keep their latest revision on their own NIP-65 write relays.
  // Look those up once discovery settles, then check the extra relays (best-effort, not coverage).
  const authorKeys = authors.slice(0, 250).map(([pubkey]) => pubkey);
  const outbox = useQuery({
    queryKey: ['tunestr-live-outbox', authorKeys.join('|'), baseRelays.join('|')],
    enabled: enabled && authorKeys.length > 0 && !discoveryFetching,
    staleTime: 10 * 60 * 1000,
    queryFn: ({ signal }) => outboxRelaysForAuthors(nostr, baseRelays, authorKeys, signal),
  });
  const outboxRelayList = (outbox.data ?? []).filter(url => !relays.some(known => normalizeRelayAddress(known) === normalizeRelayAddress(url)));
  const outboxChecks = useQueries({
    queries: outboxRelayList.map(relay => ({
      queryKey: ['tunestr-live-revisions', relay, revisionKey],
      enabled: enabled && revisionFilters.length > 0 && !discoveryFetching && outbox.isSuccess,
      staleTime: 30_000,
      refetchInterval: 60_000,
      refetchIntervalInBackground: false,
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) => readLiveRelay(nostr, relay, revisionFilters, signal),
    })),
  });
  const revisions = new Map<string, NostrEvent>();
  const n94 = new Map<string, NostrEvent>();
  const since = Math.floor(Date.now() / 1000) - LIVE_WINDOW_SECONDS;
  for (const result of [...results, ...checks, ...outboxChecks]) {
    for (const event of result.data?.events ?? []) {
      if (event.created_at < since) continue;
      if (event.kind === 1053) { n94.set(event.id, event); continue; }
      const key = streamCoordinate(event);
      if (!key) continue;
      const previous = revisions.get(key);
      if (!previous || isNewerReplaceableEvent(event, previous)) revisions.set(key, event);
    }
  }
  const streams = [...revisions.values()].flatMap(event => {
    const d = tagValue(event, 'd');
    const cached = d ? client.getQueryData<NostrEvent>(['library-read-event', `30311:${event.pubkey}:${d}`]) : undefined;
    const latest = cached && isNewerReplaceableEvent(cached, event) ? cached : event;
    const stream = parseStreamForScope(latest, scope);
    return stream?.isLive && latest.created_at >= since ? [stream] : [];
  }).sort((a, b) => b.createdAt - a.createdAt);
  // N94 events have no status updates; do not label older announcements as live.
  streams.push(...[...n94.values()].filter(event => event.created_at >= Date.now() / 1000 - LIVE_STALE_SECONDS).flatMap(event => {
    const stream = parseStreamForScope(event, scope);
    return stream ? [stream] : [];
  }).sort((a, b) => b.createdAt - a.createdAt));
  const completed = results.filter(result => result.data?.complete && !result.isError).length;
  const incomplete = results.filter(result => result.isError || result.data?.complete === false).length;
  // Relays that did not finish a live check, for the page status badge (DROPS and Ostrify are not counted).
  const incompleteRelays = results.flatMap((result, index) => (result.isError || result.data?.complete === false ? [relays[index]] : []))
    .filter((url): url is string => !!url && url !== OSTRIFY_RELAY_URL);
  const revisionIncomplete = authors.length > 250 || (revisionFilters.length > 0 && checks.some(result => result.isError || result.data?.complete === false || result.isPending));
  return {
    streams, completed, incomplete: incomplete + (revisionIncomplete ? 1 : 0), incompleteRelays, relayCount: relays.length,
    isLoading: enabled && results.some(result => result.isPending && result.isFetching),
    isFetching: enabled && [...results, ...checks, ...outboxChecks].some(result => result.isFetching),
    refetch: () => Promise.all([...results, ...checks.filter(() => revisionFilters.length > 0), ...outboxChecks.filter(() => revisionFilters.length > 0)].map(result => result.refetch())),
  };
}

/**
 * Recordings feed for one stream list. Music Streams relies on TuneStr's topical relay filters.
 * Other Streams is read without topic filters, because relays cannot ask for everything except a
 * tag, and keeps the streams that turn out not to be music.
 */
export function useTunestrStreams(enabled = true, scope: StreamScope = 'music') {
  const { nostr } = useNostr();
  const client = useQueryClient();
  const { user } = useCurrentUser();
  const relays = useTunestrRelayUrls();
  const relayKey = relays.join('|');

  return useInfiniteQuery({
    queryKey: ['tunestr-live-streams', scope, relayKey, 'v2'],
    initialPageParam: undefined as number | undefined,
    enabled: enabled && relays.length > 0,
    retry: false,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnMount: true,
    queryFn: async ({ pageParam, signal }) => {
      const until = pageParam;
      const failed: string[] = [];
      const responses = await Promise.all(relays.map(async relay => {
        try {
          const timeFilter = typeof until === 'number'
            ? { until }
            : { since: Math.floor(Date.now() / 1000) - RECORDING_RECENT_WINDOW_SECONDS };
          // OR the publisher/host filters with TuneStr's topical feed filters.
          // Don't require known authors alone: the streams themselves are often
          // published by individual musicians and venues.
          const filters: NostrFilter[] = scope === 'music' ? [
            { kinds: [30311], authors: STREAM_PUBKEYS, limit: PAGE_SIZE, ...timeFilter },
            { kinds: [30311], '#t': MUSIC_TAGS, limit: PAGE_SIZE, ...timeFilter },
            { kinds: [30311], '#p': STREAM_PUBKEYS, limit: PAGE_SIZE, ...timeFilter },
            { kinds: [1053], '#t': MUSIC_TAGS, limit: PAGE_SIZE, ...timeFilter },
          ] : [
            { kinds: [30311], limit: PAGE_SIZE, ...timeFilter },
            { kinds: [1053], limit: PAGE_SIZE, ...timeFilter },
          ];
          if (relay === OSTRIFY_RELAY_URL) return { relay, events: [], ok: true };
          const events = await nostr.relay(relay).query(filters, { signal: AbortSignal.any([signal, AbortSignal.timeout(RELAY_TIMEOUT_MS)]) });
          return { relay, events, ok: true };
        } catch (error) {
          if (signal.aborted) throw error;
          failed.push(relay);
          return { relay, events: [], ok: false };
        }
      }));
      if (relays.some(relay => relay !== OSTRIFY_RELAY_URL) && !responses.some(response => response.ok && response.relay !== OSTRIFY_RELAY_URL)) throw new Error(scope === 'music' ? 'Could not query TuneStr streams from your read relays.' : 'Could not query streams from your read relays.');

      const discoveredEvents = [...new Map(responses.filter(response => response.relay !== OSTRIFY_RELAY_URL).flatMap(response => response.events).map(event => [event.id, event])).values()];
      captureDiscoveredAudioEvents(nostr, discoveredEvents, user?.pubkey);
      const coordinates = new Map<string, { pubkey: string; d: string }>();
      for (const event of discoveredEvents) {
        const address = streamCoordinate(event);
        const d = tagValue(event, 'd');
        if (address && d) coordinates.set(address, { pubkey: event.pubkey, d });
      }
      // Re-query discovered coordinates without topical or time filters: a newer
      // update may have dropped those tags or changed status to unplayable.
      const byAuthor = new Map<string, string[]>();
      for (const { pubkey, d } of coordinates.values()) byAuthor.set(pubkey, [...(byAuthor.get(pubkey) ?? []), d]);
      const authors = [...byAuthor.entries()];
      const selected = authors.slice(0, 250);
      const filters = selected.map(([author, identifiers]) => ({ kinds: [30311], authors: [author], '#d': identifiers, limit: Math.max(20, identifiers.length * 10) }));
      let unconfirmed = authors.length > selected.length;
      const checkedEvents: NostrEvent[] = [];
      if (filters.length) {
        const readCheckRelays = responses.filter(response => response.ok && response.relay !== OSTRIFY_RELAY_URL).map(response => response.relay);
        const checkRelay = async (relay: string, counts: boolean) => {
          try {
            checkedEvents.push(...await nostr.relay(relay).query(filters, { signal: AbortSignal.any([signal, AbortSignal.timeout(RELAY_TIMEOUT_MS)]) }));
          } catch (error) {
            if (signal.aborted) throw error;
            // Only the read relays count toward coverage; outbox relays are best-effort extras.
            if (!counts) return;
            unconfirmed = true;
            if (!failed.includes(relay)) failed.push(relay);
          }
        };
        // Publishers' own write relays are looked up in parallel with the read-relay checks.
        const outboxChecks = outboxRelaysForAuthors(nostr, relays, selected.map(([author]) => author), signal)
          .then(extra => Promise.all(extra.filter(url => !readCheckRelays.some(read => normalizeRelayAddress(read) === normalizeRelayAddress(url))).map(relay => checkRelay(relay, false))));
        await Promise.all([...readCheckRelays.map(relay => checkRelay(relay, true)), outboxChecks]);
      }
      const checkedCoordinates = new Set(checkedEvents.map(streamCoordinate).filter((value): value is string => !!value && coordinates.has(value)));
      if ([...coordinates.keys()].some(address => !checkedCoordinates.has(address))) unconfirmed = true;
      const latest = new Map<string, NostrEvent>();
      for (const event of [...discoveredEvents, ...checkedEvents]) {
        const address = streamCoordinate(event);
        if (!address || !coordinates.has(address)) continue;
        const previous = latest.get(address);
        if (!previous || isNewerReplaceableEvent(event, previous)) latest.set(address, event);
      }
      const revisions = [...coordinates].flatMap(([address, { pubkey, d }]) => {
        const event = reconcileLibraryEvent(client, pubkey, 30311, d, [latest.get(address)]);
        return event ? [event] : [];
      });
      const streams = discoveredEvents.flatMap(event => {
        const stream = event.kind === 1053 ? parseStreamForScope(event, scope) : null;
        return stream ? [stream] : [];
      });
      const allEvents = responses.filter(response => response.relay !== OSTRIFY_RELAY_URL).flatMap(response => response.events);
      const oldest = allEvents.reduce<number | undefined>((cursor, event) => cursor === undefined || event.created_at < cursor ? event.created_at : cursor, undefined);
      const next = typeof until === 'number'
        ? oldest === undefined ? undefined : Math.max(0, oldest - 1)
        : Math.floor(Date.now() / 1000) - RECORDING_RECENT_WINDOW_SECONDS - 1;
      return { streams, revisions, failed, unconfirmed, next, rawCount: allEvents.length, isRecentPage: typeof until !== 'number' };
    },
    getNextPageParam: (page, pages) => {
      // Always offer one older-than-recent query, even if the recent query was
      // sparse. Subsequent pages continue only when the relay batch was full.
      const hasMoreOlderResults = page.isRecentPage || page.rawCount >= PAGE_SIZE;
      const advancesCursor = pages.slice(0, -1).every(item => item.next !== page.next);
      return page.next !== undefined && hasMoreOlderResults && advancesCursor ? page.next : undefined;
    },
  });
}
