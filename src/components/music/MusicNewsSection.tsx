import { useReturnState } from "@/lib/returnPath";
import { useEffect, useMemo, useRef, useState } from "react";
import type { NostrEvent } from "@nostrify/nostrify";
import { Link } from "react-router-dom";
import { nip19 } from "nostr-tools";
import { ArrowRight, CalendarDays, MapPin, Newspaper, RefreshCw } from "lucide-react";
import { useAuthor } from "@/hooks/useAuthor";
import { calendarIdentifier, calendarItem, calendarTagValue, isMusicNewsEvent, useMusicCalendar, useMusicNews, type CalendarItem } from "@/hooks/useMusicNews";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { readHomeSessionSnapshot, writeHomeSessionSnapshot } from "@/lib/homeSession";
import { genUserName } from "@/lib/sanitize";
import { Skeleton } from "@/components/ui/skeleton";
import type { PageStatusIssue } from "@/components/music/PageStatusBadge";
import { newsTitle } from "@/lib/newsTitle";

function newsExcerpt(event: NostrEvent): string {
  const summary = event.tags.find(([name]) => name === "summary")?.[1]?.trim();
  const text = summary || event.content.replace(/\s+/g, " ").trim();
  return text.length > 220 ? `${text.slice(0, 217).trimEnd()}…` : text;
}

/** In-app path for a news post: /<naddr> for articles, /<nevent> for notes. */
function newsPostPath(event: NostrEvent): string | undefined {
  if (event.kind === 30023) {
    const identifier = event.tags.find(([name]) => name === "d")?.[1];
    if (!identifier) return undefined;
    return `/${nip19.naddrEncode({ identifier, pubkey: event.pubkey, kind: event.kind })}`;
  }

  return `/${nip19.neventEncode({ id: event.id, author: event.pubkey, kind: event.kind })}`;
}

export function MusicNewsCard({ event }: { event: NostrEvent }) {
  const author = useAuthor(event.pubkey);
  const authorName = author.data?.metadata?.display_name || author.data?.metadata?.name || genUserName(event.pubkey);
  const returnState = useReturnState();
  const link = newsPostPath(event);
  const published = new Date(event.created_at * 1000);

  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card p-3 shadow-sm transition-colors hover:border-primary/40 hover:bg-accent/30">
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium uppercase tracking-wider">
          <Newspaper className="size-3.5 text-primary" aria-hidden="true" />
          {event.kind === 30023 ? "Article" : "Nostr post"}
        </span>
        <time dateTime={published.toISOString()} className="shrink-0">{published.toLocaleDateString()}</time>
      </div>
      <h3 className="mt-2 line-clamp-2 text-base font-semibold leading-snug">{newsTitle(event)}</h3>
      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{newsExcerpt(event)}</p>
      <div className="mt-3 flex min-w-0 items-center justify-between gap-3 border-t pt-2 text-xs">
        <span className="truncate text-muted-foreground">{authorName}</span>
        {link && (
          <Link
            to={link}
            state={returnState}
            className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
            aria-label={`Read ${newsTitle(event)}`}
          >
            Read <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        )}
      </div>
    </article>
  );
}

type SavedCalendarItem = { event: NostrEvent; relay: string };
type NewsEventsSnapshot = { news?: NostrEvent[]; events?: SavedCalendarItem[]; cachedEvents?: boolean };

function isSavedEvent(value: unknown): value is NostrEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  return typeof event.id === "string" && /^[0-9a-f]{64}$/.test(event.id)
    && typeof event.pubkey === "string" && /^[0-9a-f]{64}$/.test(event.pubkey)
    && typeof event.sig === "string" && /^[0-9a-f]{128}$/.test(event.sig)
    && typeof event.kind === "number" && typeof event.created_at === "number"
    && Number.isSafeInteger(event.created_at) && Number.isFinite(new Date(event.created_at * 1000).getTime())
    && typeof event.content === "string" && Array.isArray(event.tags)
    && event.tags.every((tag: unknown) => Array.isArray(tag) && tag.every((part: unknown) => typeof part === "string"));
}

function isNewsEventsSnapshot(value: unknown): value is NewsEventsSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.cachedEvents !== undefined && typeof snapshot.cachedEvents !== "boolean") return false;
  if (snapshot.news !== undefined && (!Array.isArray(snapshot.news) || snapshot.news.length > 2 || !snapshot.news.every((event: unknown) => isSavedEvent(event) && isMusicNewsEvent(event)))) return false;
  if (snapshot.events !== undefined && (!Array.isArray(snapshot.events) || snapshot.events.length > 2 || !snapshot.events.every((item: unknown) => {
    if (!item || typeof item !== "object") return false;
    const saved = item as Record<string, unknown>;
    if (!isSavedEvent(saved.event) || typeof saved.relay !== "string") return false;
    try {
      const url = new URL(saved.relay);
      return (url.protocol === "wss:" || url.protocol === "ws:") && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
  }))) return false;
  return snapshot.news !== undefined || snapshot.events !== undefined;
}

export function MusicNewsSection({ enabled = true, home = false, sessionScope, onIssuesChange, onRetryingChange, retrySignal }: { enabled?: boolean; home?: boolean; sessionScope?: string; onIssuesChange?: (issues: PageStatusIssue[]) => void; onRetryingChange?: (retrying: boolean) => void; retrySignal?: number } = {}) {
  const { user } = useCurrentUser();
  const snapshotKey = `music-news-events:${user?.pubkey ?? "public"}`;
  const stored = useMemo(() => home ? readHomeSessionSnapshot(snapshotKey, isNewsEventsSnapshot) : null, [home, snapshotKey]);
  const [snapshotState, setSnapshotState] = useState<{ key: string; value: NewsEventsSnapshot } | null>(() => stored ? { key: snapshotKey, value: stored } : null);
  const [refreshing, setRefreshing] = useState(false);
  const snapshot = home ? (snapshotState?.key === snapshotKey ? snapshotState.value : stored) : null;
  const savedEvents = snapshot?.events?.flatMap(({ event, relay }) => {
    const item = calendarItem(event, relay, new Date());
    return item ? [item] : [];
  });
  // Keep previously found selections stable for this tab, but look for replacements
  // once all saved scheduled events have passed.
  const hasCurrentEvents = savedEvents && savedEvents.length > 0;
  const news = useMusicNews(enabled && !snapshot?.news, home, sessionScope);
  const calendar = useMusicCalendar(enabled && (!snapshot?.events || !hasCurrentEvents));
  const newsItems = snapshot?.news ?? news.events.slice(0, 2);
  const eventItems = hasCurrentEvents ? savedEvents : calendar.events.slice(0, 2);
  const showingSavedEvents = Boolean(hasCurrentEvents);
  const eventSelectionCached = showingSavedEvents ? snapshot?.cachedEvents : calendar.cached;

  useEffect(() => {
    if (!home || !enabled) return;
    const next: NewsEventsSnapshot = { ...snapshot };
    let changed = false;
    if (!snapshot?.news && news.isSuccess && !news.isFetching && news.events.length > 0) {
      next.news = news.events.slice(0, 2);
      changed = true;
    }
    if ((!snapshot?.events || !hasCurrentEvents) && !calendar.loading && calendar.events.length > 0) {
      next.events = calendar.events.slice(0, 2).map(({ event, relay }) => ({ event, relay }));
      next.cachedEvents = calendar.cached;
      changed = true;
    }
    if (!changed) return;
    writeHomeSessionSnapshot(snapshotKey, next);
    setSnapshotState({ key: snapshotKey, value: next });
  }, [home, enabled, snapshot, hasCurrentEvents, news.isSuccess, news.isFetching, news.events, calendar.loading, calendar.events, calendar.cached, snapshotKey]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const [updatedNews, updatedCalendar] = await Promise.all([news.refetch(), calendar.refetch()]);
      if (!home) return;
      const next: NewsEventsSnapshot = { ...snapshot };
      if (updatedNews.isSuccess) {
        next.news = [...new Map((updatedNews.data?.pages.flatMap(page => page.events) ?? []).filter(isMusicNewsEvent).map(event => [event.id, event])).values()]
          .sort((a, b) => b.created_at - a.created_at).slice(0, 2);
      }
      if (updatedCalendar.hasResults) {
        next.events = updatedCalendar.events.slice(0, 2).map(({ event, relay }) => ({ event, relay }));
        next.cachedEvents = updatedCalendar.cached;
      }
      writeHomeSessionSnapshot(snapshotKey, next);
      setSnapshotState({ key: snapshotKey, value: next });
    } finally {
      setRefreshing(false);
    }
  };

  const lastRetrySignal = useRef(retrySignal);
  useEffect(() => {
    if (retrySignal === undefined || retrySignal === lastRetrySignal.current) return;
    lastRetrySignal.current = retrySignal;
    // The manual retry handler sets its loading flag before refetching.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (enabled) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retrySignal]);

  useEffect(() => {
    onRetryingChange?.(enabled && refreshing);
  }, [enabled, refreshing, onRetryingChange]);

  useEffect(() => {
    if (!onIssuesChange) return;
    if (!enabled) {
      onIssuesChange([]);
      return;
    }
    const issues: PageStatusIssue[] = [];
    if (!snapshot?.news && news.isError && news.events.length === 0) issues.push({ label: "Music news couldn't be loaded from your relays" });
    if (!hasCurrentEvents && !calendar.loading && calendar.relayCount > 0 && calendar.completed === 0) issues.push({ label: "Music events couldn't be loaded from your relays" });
    if (news.relayCount > 0 && !news.isFetching && news.incomplete > 0) issues.push({ label: `${news.incomplete} relay${news.incomplete === 1 ? "" : "s"} didn't finish checking; music news may be incomplete` });
    if (!calendar.loading && calendar.incomplete > 0) issues.push({ label: `${calendar.incomplete} relay${calendar.incomplete === 1 ? "" : "s"} didn't finish checking; music events may be incomplete` });
    onIssuesChange(issues);
  }, [onIssuesChange, enabled, snapshot?.news, news.isError, news.events.length, news.isFetching, news.incomplete, news.relayCount, calendar.completed, calendar.relayCount, calendar.loading, calendar.incomplete, hasCurrentEvents]);

  return (
    <section className="w-full min-w-0 max-w-full space-y-3 overflow-hidden" aria-labelledby="music-news-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="music-news-heading" className="text-2xl font-bold tracking-tight">Music news & events on Nostr</h2>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => void refresh()} disabled={!enabled || refreshing} aria-label={refreshing ? "Refreshing music news and events" : "Refresh music news and events"} title="Refresh music news and events" className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50">
            <RefreshCw className={`size-4 ${refreshing ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" />
          </button>
          <Link to="/music-news" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">
            See all <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">Recent music updates and upcoming events shared across your relays.</p>
      <div className="grid w-full min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {!enabled || (news.isLoading && newsItems.length === 0) ? (
          Array.from({ length: 2 }, (_, index) => <Skeleton key={`news-loading-${index}`} className="h-36 rounded-xl" />)
        ) : newsItems.length ? newsItems.map(event => <MusicNewsCard key={event.id} event={event} />) : (
          <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground sm:col-span-2 xl:col-span-2">
            {news.isError ? "Music news could not be loaded." : "No recent music news found on your relays."}
          </div>
        )}
        {!enabled || (calendar.loading && eventItems.length === 0) ? (
          Array.from({ length: 2 }, (_, index) => <Skeleton key={`events-loading-${index}`} className="h-36 rounded-xl" />)
        ) : eventItems.length ? eventItems.map(item => <MusicCalendarCard key={`${item.event.kind}:${item.event.pubkey}:${calendarIdentifier(item.event)}`} item={item} />) : (
          <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground sm:col-span-2 xl:col-span-2">
            {calendar.completed === 0 && calendar.relayCount ? "Music events could not be loaded." : calendar.relayCount ? "No upcoming music events found in this relay sample." : "No read relays are enabled for music events."}
          </div>
        )}
      </div>
      {enabled && eventItems.length > 0 && (showingSavedEvents || eventSelectionCached) && <p className="text-xs text-muted-foreground">{showingSavedEvents ? "Showing this tab’s saved selection; event details may have changed." : "Some events were previously found and may have changed."}</p>}
    </section>
  );
}
export function MusicCalendarCard({ item }: { item: CalendarItem }) {
  const returnState = useReturnState();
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
        <span><span className="block text-xs uppercase tracking-wider">Music event</span><time dateTime={allDay ? calendarTagValue(event, "start") : start.toISOString()}>{dateLabel}{allDay ? " · All day" : " · Your local time"}</time></span>
      </div>
      <h3 className="mt-3 line-clamp-2 break-words text-base font-semibold leading-snug">{title}</h3>
      {location && <p className="mt-2 flex min-w-0 items-start gap-2 text-sm text-muted-foreground"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span className="line-clamp-2 break-all">{location}</span></p>}
      <div className="mt-auto flex min-w-0 items-center justify-between gap-3 border-t pt-3 text-xs">
        <span className="truncate text-muted-foreground">By {authorName}</span>
        <Link to={`/${address}`} state={{ ...returnState, calendarEvent: event }} className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary" aria-label={`View details for ${title}`}>
          Event details <span aria-hidden="true">→</span>
        </Link>
      </div>
    </article>
  );
}
