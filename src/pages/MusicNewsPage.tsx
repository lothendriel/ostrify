import { useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NPool, NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { useSeoMeta } from "@unhead/react";
import { CalendarDays, ExternalLink, MapPin } from "lucide-react";
import { nip19 } from "nostr-tools";
import { MusicNewsCard } from "@/components/music/MusicNewsSection";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppContext } from "@/hooks/useAppContext";
import { useAuthor } from "@/hooks/useAuthor";
import { useMusicNews } from "@/hooks/useMusicNews";
import { normalizeRelayAddress } from "@/lib/appRelays";
import { genUserName } from "@/lib/sanitize";

const MUSIC_EVENT_TAGS = ["music", "Music", "MUSIC", "livemusic", "liveMusic", "live-music", "concert", "Concert", "concerts", "gig", "gigs", "musicfestival", "music-festival", "musicevent", "music-event", "livemusicperformance", "musica", "música"];
const MUSIC_EVENT_CUE = /\b(live music|live performance|concerts?|music festival|music show|album release show|open mic|dj set|live gig|music gig|musical performance)\b/i;
const RELAY_TIMEOUT_MS = 12000;
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHED_RELAY_EVENTS = 1200;

type CalendarItem = {
  event: NostrEvent;
  title: string;
  start: Date;
  allDay: boolean;
  location?: string;
  relay: string;
};

function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tag]) => tag === name)?.[1]?.trim() || undefined;
}

function calendarIdentifier(event: NostrEvent): string | undefined {
  const identifier = event.tags.find(([tag]) => tag === "d")?.[1];
  return identifier?.trim() && new TextEncoder().encode(identifier).length <= 255 ? identifier : undefined;
}

function parseDate(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : undefined;
}

function calendarItem(event: NostrEvent, relay: string, now: Date): CalendarItem | undefined {
  const identifier = calendarIdentifier(event);
  const title = tagValue(event, "title") || tagValue(event, "name");
  const startValue = tagValue(event, "start");
  if (!identifier || !/^[0-9a-f]{64}$/.test(event.pubkey) || !title || !startValue || ![31922, 31923].includes(event.kind)) return undefined;

  const tags = event.tags.flatMap(([name, value]) => name === "t" && value ? [value.toLowerCase()] : []);
  const text = `${title} ${tagValue(event, "summary") || ""} ${event.content}`;
  if (!tags.some(tag => MUSIC_EVENT_TAGS.some(topic => topic.toLowerCase() === tag)) && !MUSIC_EVENT_CUE.test(text)) return undefined;

  const endValue = tagValue(event, "end");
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
  return { event, title, start, allDay: event.kind === 31922, location: tagValue(event, "location"), relay };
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

function useMusicCalendar() {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const client = useQueryClient();
  const excluded = new Set(config.excludedUserRelayUrls.map(normalizeRelayAddress));
  const relays = [...new Set(config.relayMetadata.relays.filter(relay => relay.read && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url))].sort();
  const results = useQueries({
    queries: relays.map(relay => ({
      queryKey: ["nostr", "music-calendar-relay", relay],
      staleTime: 5 * 60 * 1000,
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
  const events = [...latest.values()].flatMap(({ event, relay }) => {
    const item = calendarItem(event, relay, now);
    return item ? [item] : [];
  }).sort((a, b) => a.start.getTime() - b.start.getTime());
  const loading = results.some(result => result.isFetching);
  const incomplete = results.filter(result => result.isError || result.data?.complete === false).length;
  const cached = results.some(result => result.data?.cached || (result.isError && !!result.data?.events.length));
  return {
    events, loading, incomplete, cached, relayCount: relays.length,
    completed: results.filter(result => result.data?.complete && !result.isFetching).length,
    refetch: () => { void Promise.all(results.map(result => result.refetch())); },
  };
}

function MusicCalendarCard({ item }: { item: CalendarItem }) {
  const { event, title, start, allDay, location, relay } = item;
  const author = useAuthor(event.pubkey);
  const authorName = author.data?.metadata?.display_name || author.data?.metadata?.name || genUserName(event.pubkey);
  const identifier = calendarIdentifier(event)!;
  const address = nip19.naddrEncode({ identifier, pubkey: event.pubkey, kind: event.kind, relays: [relay] });
  const dateLabel = allDay
    ? start.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : start.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <article className="flex min-w-0 flex-col rounded-xl border bg-card p-4 shadow-sm transition-colors hover:border-primary/40">
      <div className="flex items-start gap-2 text-sm font-medium text-primary">
        <CalendarDays className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <time dateTime={allDay ? tagValue(event, "start") : start.toISOString()}>{dateLabel}{allDay ? " · All day" : " · Your local time"}</time>
      </div>
      <h3 className="mt-3 line-clamp-2 break-words text-base font-semibold leading-snug">{title}</h3>
      {location && <p className="mt-2 flex min-w-0 items-start gap-2 text-sm text-muted-foreground"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span className="line-clamp-2 break-all">{location}</span></p>}
      <div className="mt-auto flex min-w-0 items-center justify-between gap-3 border-t pt-3 text-xs">
        <span className="truncate text-muted-foreground">By {authorName}</span>
        <a href={`https://www.flockstr.com/event/${address}`} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary" aria-label={`View ${title} on Flockstr`}>
          Event details <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>
    </article>
  );
}

export default function MusicNewsPage() {
  const news = useMusicNews();
  const calendar = useMusicCalendar();
  const [showAllEvents, setShowAllEvents] = useState(false);
  const visibleEvents = showAllEvents ? calendar.events : calendar.events.slice(0, 8);

  useSeoMeta({
    title: "Music news and events on Nostr — Ostrify",
    description: "Discover music news and upcoming music events shared across Nostr.",
  });

  return (
    <main className="space-y-8 p-4 sm:p-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">From your Nostr relays</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Music news on Nostr</h1>
        <p className="mt-2 max-w-2xl text-muted-foreground">Discover music updates and upcoming events shared across your enabled read relays.</p>
        <nav aria-label="On this page" className="mt-4 flex flex-wrap gap-4 text-sm font-medium text-primary">
          <a href="#music-events" className="hover:underline focus-visible:outline-2 focus-visible:outline-primary">Upcoming events</a>
          <a href="#music-news" className="hover:underline focus-visible:outline-2 focus-visible:outline-primary">Music news</a>
        </nav>
      </header>

      <section id="music-events" aria-labelledby="music-events-heading" className="space-y-4 scroll-mt-4">
        <div>
          <h2 id="music-events-heading" className="text-2xl font-bold tracking-tight">Upcoming music events</h2>
          <p className="mt-1 text-sm text-muted-foreground">Concerts, gigs, and music gatherings found on your relays. Results are a sample and may be incomplete.</p>
        </div>
        {calendar.events.length > 0 ? (
          <>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {visibleEvents.map(item => <MusicCalendarCard key={`${item.event.kind}:${item.event.pubkey}:${calendarIdentifier(item.event)}`} item={item} />)}
            </div>
            {calendar.events.length > 8 && <Button type="button" variant="outline" onClick={() => setShowAllEvents(!showAllEvents)}>{showAllEvents ? "Show fewer events" : `Show all ${calendar.events.length} events`}</Button>}
          </>
        ) : calendar.loading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="Loading music events">
            {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-36 rounded-xl" />)}
          </div>
        ) : calendar.completed === 0 ? (
          <div role="alert" className="rounded-xl border border-dashed p-8 text-sm text-muted-foreground">
            {calendar.relayCount ? <>Your read relays could not finish checking for music events. <button type="button" className="font-medium text-primary hover:underline" onClick={calendar.refetch}>Try again</button> or check your relay settings.</> : "No read relays are enabled. Check your relay settings."}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No upcoming music events found in this relay sample. Try again later or check your read relays.</div>
        )}
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {!calendar.relayCount ? "" : calendar.loading ? "Checking your read relays; events appear as relays respond…" : calendar.incomplete ? `${calendar.incomplete} ${calendar.incomplete === 1 ? "relay did" : "relays did"} not finish checking; results may be incomplete.` : "Relay checks finished. Results may still be incomplete."}
          {calendar.cached && " Previously found events are included and may have changed."}
          {!calendar.loading && calendar.relayCount > 0 && <> <button type="button" className="font-medium text-primary hover:underline" onClick={calendar.refetch}>Refresh events</button></>}
        </p>
      </section>

      <section id="music-news" aria-labelledby="music-news-page-heading" className="space-y-4 scroll-mt-4 border-t pt-8">
        <div>
          <h2 id="music-news-page-heading" className="text-2xl font-bold tracking-tight">Nostr music news</h2>
          <p className="mt-1 text-sm text-muted-foreground">Recent music updates, reviews, releases, and articles.</p>
        </div>
        {news.isLoading && news.events.length === 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="Loading music news">
            {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-36 rounded-xl" />)}
          </div>
        ) : news.isError && news.events.length === 0 ? (
          <div role="alert" className="rounded-xl border border-dashed p-8 text-sm text-muted-foreground">
            Music news could not be loaded from your relays. <button type="button" className="font-medium text-primary hover:underline" onClick={() => void news.refetch()}>Try again</button>
          </div>
        ) : news.events.length === 0 ? (
          <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No recent music news found on your relays. Posts tagged with music topics will appear here.</div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground" aria-live="polite">{news.events.length} news {news.events.length === 1 ? "item" : "items"} loaded</p>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {news.events.map((event) => <MusicNewsCard key={event.id} event={event} />)}
            </div>
            {news.isFetchNextPageError && <p role="alert" className="text-sm text-destructive">Couldn’t load more music news. <button type="button" className="underline" onClick={() => void news.fetchNextPage()}>Try again</button></p>}
            {news.hasNextPage && <div className="flex justify-center border-t pt-5"><Button type="button" variant="outline" onClick={() => void news.fetchNextPage()} disabled={news.isFetchingNextPage}>{news.isFetchingNextPage ? "Loading more news…" : "Load more news"}</Button></div>}
          </>
        )}
      </section>
    </main>
  );
}
