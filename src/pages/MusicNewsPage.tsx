import { useReturnState } from "@/lib/returnPath";
import { useState } from "react";
import { Link } from "react-router-dom";
import { CalendarPlus } from "lucide-react";
import { useSeoMeta } from "@unhead/react";
import { MusicCalendarCard, MusicNewsCard } from "@/components/music/MusicNewsSection";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { calendarIdentifier, useMusicCalendar, useMusicNews } from "@/hooks/useMusicNews";

export default function MusicNewsPage() {
  const returnState = useReturnState();
  const news = useMusicNews();
  const calendar = useMusicCalendar();
  const [showAllEvents, setShowAllEvents] = useState(false);
  const visibleEvents = showAllEvents ? calendar.events : calendar.events.slice(0, 8);
  const calendarFailed = !calendar.loading && calendar.relayCount > 0 && calendar.completed === 0;
  const calendarIncomplete = !calendar.loading && calendar.incomplete > 0;
  const newsIncomplete = !news.isFetching && news.relayCount > 0 && news.incomplete > 0;
  const pageIssues: PageStatusIssue[] = [
    ...(calendarFailed ? [{ label: "Your read relays couldn't finish checking for music events" }] : []),
    ...(calendarIncomplete ? [{ label: `${calendar.incomplete} relay${calendar.incomplete === 1 ? "" : "s"} didn't finish checking; music events may be incomplete` }] : []),
    ...(news.isError && news.events.length === 0 ? [{ label: "Music news couldn't be loaded from your relays" }] : []),
    ...(news.isFetchNextPageError ? [{ label: "More music news couldn't be loaded" }] : []),
    ...(newsIncomplete ? [{ label: `${news.incomplete} relay${news.incomplete === 1 ? "" : "s"} didn't finish checking; music news may be incomplete` }] : []),
  ];
  const retryPage = () => Promise.all([
    ...(calendarFailed || calendarIncomplete ? [calendar.refetch()] : []),
    ...(news.isError || news.isFetchNextPageError || newsIncomplete ? [news.refetch()] : []),
  ]);
  const retryingPage = calendar.loading || news.isFetching;

  useSeoMeta({
    title: "Music news and events on Nostr — Ostrify",
    description: "Discover music news and upcoming music events shared across Nostr.",
  });

  return (
    <main className="space-y-8 p-4 sm:p-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">From your Nostr relays</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Music news &amp; Events on Nostr</h1>
        <p className="mt-2 max-w-2xl text-muted-foreground">Discover music updates and upcoming events shared across your enabled read relays.</p>
        <nav aria-label="On this page" className="mt-4 flex flex-wrap gap-4 text-sm font-medium text-primary">
          <a href="#music-events" className="hover:underline focus-visible:outline-2 focus-visible:outline-primary">Upcoming events</a>
          <a href="#music-news" className="hover:underline focus-visible:outline-2 focus-visible:outline-primary">Music news</a>
        </nav>
        <PageStatusBadge className="mt-4" showRelaySettingsLink issues={pageIssues} onRetry={retryPage} isRetrying={retryingPage} />
      </header>

      <section id="music-events" aria-labelledby="music-events-heading" className="space-y-4 scroll-mt-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="music-events-heading" className="text-2xl font-bold tracking-tight">Upcoming music events</h2>
            <p className="mt-1 text-sm text-muted-foreground">Concerts, gigs, and music gatherings found on your relays. Results are a sample and may be incomplete.</p>
          </div>
          <Link to="/music-news/list-event" state={returnState} className="music-event-cta inline-flex h-12 w-full items-center justify-center gap-2 rounded-full px-6 text-base font-bold shadow-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary sm:w-auto"><CalendarPlus aria-hidden="true" className="size-5" />List Event</Link>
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
          <div role="status" className="rounded-xl border border-dashed p-8 text-sm text-muted-foreground">
            {calendar.relayCount ? "Your read relays could not finish checking for music events." : "No read relays are enabled. Check your relay settings."}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No upcoming music events found in this relay sample.</div>
        )}
        {(calendar.loading || calendar.cached) && <p className="text-sm text-muted-foreground" aria-live="polite">
          {calendar.loading && "Checking your read relays; events appear as relays respond…"}
          {calendar.cached && " Previously found events are included and may have changed."}
        </p>}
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
          <div role="status" className="rounded-xl border border-dashed p-8 text-sm text-muted-foreground">
            Music news could not be loaded from your relays.
          </div>
        ) : news.events.length === 0 ? (
          <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No recent music news found on your relays. Posts tagged with music topics will appear here.</div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {news.events.length} news {news.events.length === 1 ? "item" : "items"} loaded
            </p>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {news.events.map((event) => <MusicNewsCard key={event.id} event={event} />)}
            </div>
            {news.hasNextPage && <div className="flex justify-center border-t pt-5"><Button type="button" variant="outline" onClick={() => void news.fetchNextPage()} disabled={news.isFetchingNextPage}>{news.isFetchingNextPage ? "Loading more news…" : "Load more news"}</Button></div>}
          </>
        )}
      </section>
    </main>
  );
}
