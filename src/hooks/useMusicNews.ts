import { useInfiniteQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NPool, NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { homeSessionQueryKey } from '@/lib/homeSession';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { normalizeRelayAddress } from '@/lib/appRelays';

export const MUSIC_NEWS_TAGS = [
  "music",
  "musicnews",
  "newmusic",
  "musicindustry",
  "musicjournalism",
  "musicreview",
  "albumreview",
  "musicbusiness",
  "musictechnology",
  "concert",
  "livemusic",
];

const PAGE_SIZE = 60;
const HOME_PAGE_SIZE = 20;

export function isMusicNewsEvent(event: NostrEvent): boolean {
  if (event.kind !== 1 && event.kind !== 30023) return false;
  if (event.kind === 30023 && !event.tags.find(([name]) => name === "d")?.[1]) return false;

  const hashtags = event.tags.flatMap(([name, value]) => name === "t" && value ? [value.toLowerCase()] : []);
  const text = event.content.toLowerCase();
  const broadMusicTag = hashtags.includes("music");
  const focusedTopic = MUSIC_NEWS_TAGS.some((tag) => tag !== "music" && hashtags.includes(tag));
  const editorialCue = /\b(news|review|album|single|release|announces?|announced|tour|concert|festival|industry|label|record deal|charts?|interview|music video)\b/i.test(text);
  return focusedTopic || (broadMusicTag && editorialCue);
}

const NEWS_RELAY_TIMEOUT_MS = 10000;

/** Per-relay pagination cursors. `null` means "retry this relay from its newest events". */
export type MusicNewsCursors = Record<string, number | null>;
export type MusicNewsPage = {
  events: NostrEvent[];
  cursors: MusicNewsCursors;
  /** Relays that errored or did not send EOSE before the deadline. */
  incomplete: number;
};

/** Read relays used for music news, matching the calendar's relay selection. */
export function readRelayUrls(config: { relayMetadata: { relays: { url: string; read: boolean }[] }; excludedUserRelayUrls: string[] }): string[] {
  const excluded = new Set(config.excludedUserRelayUrls.map(normalizeRelayAddress));
  return [...new Set(config.relayMetadata.relays
    .filter((relay) => relay.read && !excluded.has(normalizeRelayAddress(relay.url)))
    .map((relay) => relay.url))].sort();
}

/** Collect EVENT messages from one relay until EOSE or the deadline, keeping partial results. */
async function readNewsRelay(nostr: NPool, relay: string, filter: NostrFilter, signal: AbortSignal): Promise<{ events: NostrEvent[]; complete: boolean }> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), NEWS_RELAY_TIMEOUT_MS);
  const events: NostrEvent[] = [];
  let complete = false;
  try {
    for await (const message of nostr.relay(relay).req([filter], { signal: AbortSignal.any([signal, controller.signal]) })) {
      if (message[0] === "EVENT") events.push(message[2]);
      else if (message[0] === "EOSE") { complete = true; break; }
    }
  } catch {
    // Timeouts, closes, and disconnects keep any events already received.
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
  if (signal.aborted) throw signal.reason;
  return { events, complete };
}

/** Fetch one page from every targeted relay, merging whatever each relay returned. */
async function fetchMusicNewsPage(
  nostr: NPool,
  relays: string[],
  limit: number,
  cursors: MusicNewsCursors | undefined,
  signal: AbortSignal,
): Promise<MusicNewsPage> {
  const targets = cursors ? relays.filter((relay) => relay in cursors) : relays;
  const results = await Promise.all(targets.map(async (relay) => {
    const until = cursors?.[relay];
    const filter: NostrFilter = {
      kinds: [1, 30023],
      "#t": MUSIC_NEWS_TAGS,
      limit,
      ...(until !== undefined && until !== null ? { until } : {}),
    };
    try {
      return { relay, until, failed: false, ...(await readNewsRelay(nostr, relay, filter, signal)) };
    } catch (error) {
      if (signal.aborted) throw error;
      return { relay, until, failed: true, events: [] as NostrEvent[], complete: false };
    }
  }));

  if (results.length > 0 && results.every((result) => result.failed)) {
    throw new Error("No music news relays responded");
  }

  const nextCursors: MusicNewsCursors = {};
  for (const result of results) {
    const oldest = result.events.length ? Math.min(...result.events.map((event) => event.created_at)) : undefined;
    if (result.events.length >= limit || (oldest !== undefined && !result.complete)) {
      // Full page, or a partial page from a slow relay: continue below the oldest event seen.
      nextCursors[result.relay] = (oldest as number) - 1;
    } else if (result.failed || !result.complete) {
      // Nothing usable from this relay yet: retry the same window next time.
      nextCursors[result.relay] = result.until ?? null;
    }
    // A complete, short page means this relay has no older events, so it drops out.
  }

  const events = [...new Map(results.flatMap((result) => result.events).map((event) => [event.id, event])).values()]
    .sort((a, b) => b.created_at - a.created_at);

  return {
    events,
    cursors: nextCursors,
    incomplete: results.filter((result) => result.failed || !result.complete).length,
  };
}

export function useMusicNews(enabled = true, home = false, sessionScope?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const relays = readRelayUrls(config);
  const scopedSession = sessionScope ? `${sessionScope}:${user?.pubkey ?? 'public'}` : undefined;
  const limit = home ? HOME_PAGE_SIZE : PAGE_SIZE;
  const query = useInfiniteQuery({
    queryKey: homeSessionQueryKey(scopedSession, ["music-news-v2", MUSIC_NEWS_TAGS, home ? "home" : "full"]),
    initialPageParam: undefined as MusicNewsCursors | undefined,
    staleTime: sessionScope ? Infinity : 5 * 60 * 1000,
    enabled: enabled && relays.length > 0,
    refetchOnMount: sessionScope ? false : true,
    refetchOnWindowFocus: sessionScope ? false : undefined,
    retry: 1,
    queryFn: async ({ pageParam, signal }): Promise<MusicNewsPage> => {
      return fetchMusicNewsPage(nostr, relays, limit, pageParam, signal);
    },
    getNextPageParam: (lastPage) => {
      // Stop when nothing came back; otherwise continue each relay from its own cursor.
      if (lastPage.events.length === 0 || Object.keys(lastPage.cursors).length === 0) return undefined;
      return lastPage.cursors;
    },
  });

  const events = [...new Map((query.data?.pages.flatMap((page) => page.events) ?? [])
    .filter(isMusicNewsEvent)
    .map((event) => [event.id, event])).values()]
    .sort((a, b) => b.created_at - a.created_at);

  return {
    ...query,
    events,
    /** Relays that did not finish on the most recent first page. */
    incomplete: query.data?.pages[0]?.incomplete ?? 0,
    relayCount: relays.length,
  };
}
const MUSIC_EVENT_TAGS = ["music", "Music", "MUSIC", "livemusic", "liveMusic", "live-music", "concert", "Concert", "concerts", "gig", "gigs", "musicfestival", "music-festival", "musicevent", "music-event", "livemusicperformance", "musica", "música"];
const MUSIC_EVENT_CUE = /\b(live music|live performance|concerts?|music festival|music show|album release show|open mic|dj set|live gig|music gig|musical performance)\b/i;
const RELAY_TIMEOUT_MS = 12000;
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHED_RELAY_EVENTS = 1200;

export type CalendarItem = {
  event: NostrEvent;
  title: string;
  start: Date;
  allDay: boolean;
  location?: string;
  relay: string;
};

export function calendarTagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tag]) => tag === name)?.[1]?.trim() || undefined;
}

export function calendarIdentifier(event: NostrEvent): string | undefined {
  const identifier = event.tags.find(([tag]) => tag === "d")?.[1];
  return identifier?.trim() && new TextEncoder().encode(identifier).length <= 255 ? identifier : undefined;
}

function parseDate(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : undefined;
}

export function calendarItem(event: NostrEvent, relay: string, now: Date): CalendarItem | undefined {
  const identifier = calendarIdentifier(event);
  const title = calendarTagValue(event, "title") || calendarTagValue(event, "name");
  const startValue = calendarTagValue(event, "start");
  if (!identifier || !/^[0-9a-f]{64}$/.test(event.pubkey) || !title || !startValue || ![31922, 31923].includes(event.kind)) return undefined;

  const tags = event.tags.flatMap(([name, value]) => name === "t" && value ? [value.toLowerCase()] : []);
  const text = `${title} ${calendarTagValue(event, "summary") || ""} ${event.content}`;
  if (!tags.some(tag => MUSIC_EVENT_TAGS.some(topic => topic.toLowerCase() === tag)) && !MUSIC_EVENT_CUE.test(text)) return undefined;

  const endValue = calendarTagValue(event, "end");
  let start: Date;
  if (event.kind === 31922) {
    const parsedStart = parseDate(startValue);
    const parsedEnd = endValue ? parseDate(endValue) : undefined;
    if (!parsedStart || (endValue && (!parsedEnd || parsedEnd <= parsedStart))) return undefined;
    // Date-only events have no timezone: compare calendar dates, not UTC instants.
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (endValue ? endValue <= today : startValue < today) return undefined;
    start = parsedStart;
  } else {
    if (!/^\d+$/.test(startValue) || (endValue && !/^\d+$/.test(endValue))) return undefined;
    const startMs = Number(startValue) * 1000;
    const endMs = endValue ? Number(endValue) * 1000 : startMs;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || (endValue && endMs <= startMs) || endMs < now.getTime()) return undefined;
    start = new Date(startMs);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(new Date(endMs).getTime())) return undefined;
  }
  return { event, title, start, allDay: event.kind === 31922, location: calendarTagValue(event, "location"), relay };
}

type RelayCalendarEvent = { event: NostrEvent; seenAt: number };
type RelayCalendarResult = { events: RelayCalendarEvent[]; complete: boolean; cached: boolean };

function calendarCoordinate(event: NostrEvent): string | undefined {
  const identifier = calendarIdentifier(event);
  return identifier && [31922, 31923].includes(event.kind) && /^[0-9a-f]{64}$/.test(event.pubkey)
    ? `${event.kind}:${event.pubkey}:${identifier}` : undefined;
}

function isNewer(candidate: NostrEvent, previous: NostrEvent): boolean {
  return candidate.created_at > previous.created_at || (candidate.created_at === previous.created_at && candidate.id < previous.id);
}

/** Keep partial EVENT messages even when a relay never sends EOSE. */
async function readCalendarRelay(nostr: NPool, relay: string, signal: AbortSignal): Promise<{ events: NostrEvent[]; complete: boolean }> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);
  const day = Math.floor(Date.now() / 86400000);
  const upcomingDays = Array.from({ length: 183 }, (_, index) => String(day + index));
  const filters: NostrFilter[] = [
    { kinds: [31922, 31923], "#t": MUSIC_EVENT_TAGS, limit: 500 },
    // NIP-52 D tags can surface older announcements for upcoming shows. Many
    // clients do not publish them, so keep the other filters too.
    { kinds: [31923], "#D": upcomingDays, limit: 500 },
    { kinds: [31922, 31923], limit: 500 },
  ];
  const events: NostrEvent[] = [];
  let complete = false;
  try {
    for await (const message of nostr.relay(relay).req(filters, { signal: AbortSignal.any([signal, controller.signal]) })) {
      if (message[0] === "EVENT") events.push(message[2]);
      else if (message[0] === "EOSE") { complete = true; break; }
      if (events.length >= MAX_CACHED_RELAY_EVENTS * 2) break;
    }
  } catch {
    // A timeout, close, or disconnect does not invalidate events already received.
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
  if (signal.aborted) throw signal.reason;
  return { events, complete };
}

function collectCalendarEvents(results: Array<{ data?: RelayCalendarResult }>, relays: string[]): CalendarItem[] {
  const latest = new Map<string, { event: NostrEvent; relay: string }>();
  const now = new Date();
  results.forEach((result, index) => {
    for (const item of result.data?.events ?? []) {
      if (now.getTime() - item.seenAt > CACHE_MAX_AGE_MS) continue;
      const key = calendarCoordinate(item.event);
      if (!key) continue;
      const previous = latest.get(key)?.event;
      if (!previous || isNewer(item.event, previous)) latest.set(key, { event: item.event, relay: relays[index] });
    }
  });
  return [...latest.values()].flatMap(({ event, relay }) => {
    const item = calendarItem(event, relay, now);
    return item ? [item] : [];
  }).sort((a, b) => a.start.getTime() - b.start.getTime());
}

export function useMusicCalendar(enabled = true) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const client = useQueryClient();
  const excluded = new Set(config.excludedUserRelayUrls.map(normalizeRelayAddress));
  const relays = [...new Set(config.relayMetadata.relays.filter(relay => relay.read && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url))].sort();
  const results = useQueries({
    queries: relays.map(relay => ({
      queryKey: ["nostr", "music-calendar-relay", relay],
      staleTime: 5 * 60 * 1000,
      enabled,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<RelayCalendarResult> => {
        const result = await readCalendarRelay(nostr, relay, signal);
        const now = Date.now();
        // Read after the network request: an IndexedDB restore may have finished
        // while the subscription was in flight.
        const prior = client.getQueryData<RelayCalendarResult>(["nostr", "music-calendar-relay", relay]);
        if (!result.complete && !result.events.length && !prior?.events.length) throw new Error("Relay did not finish");
        const merged = new Map<string, RelayCalendarEvent>();
        for (const item of prior?.events ?? []) {
          const key = calendarCoordinate(item.event);
          if (key && now - item.seenAt <= CACHE_MAX_AGE_MS) merged.set(key, item);
        }
        const observedIds = new Set<string>();
        for (const event of result.events) {
          const key = calendarCoordinate(event);
          if (!key) continue;
          observedIds.add(event.id);
          const previous = merged.get(key);
          if (!previous || isNewer(event, previous.event) || event.id === previous.event.id) merged.set(key, { event, seenAt: now });
        }
        const cached = [...merged.values()].some(item => !observedIds.has(item.event.id));
        return { events: [...merged.values()].sort((a, b) => b.seenAt - a.seenAt).slice(0, MAX_CACHED_RELAY_EVENTS), complete: result.complete, cached };
      },
    })),
  });

  const events = collectCalendarEvents(results, relays);
  const loading = enabled && results.some(result => result.isFetching);
  const incomplete = results.filter(result => result.isError || result.data?.complete === false).length;
  const cached = results.some(result => result.data?.cached || (result.isError && !!result.data?.events.length));
  return {
    events, loading, incomplete, cached, relayCount: relays.length,
    completed: results.filter(result => result.data?.complete && !result.isFetching).length,
    refetch: async () => {
      const refreshed = await Promise.all(results.map(result => result.refetch()));
      return {
        events: collectCalendarEvents(refreshed, relays),
        cached: refreshed.some(result => result.data?.cached || (result.isError && !!result.data?.events.length)),
        hasResults: refreshed.some(result => !result.isError && !!result.data),
      };
    },
  };
}
