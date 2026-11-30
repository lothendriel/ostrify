import { useReturnState } from "@/lib/returnPath";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarPlus } from "lucide-react";
import { useSeoMeta } from "@unhead/react";
import { MusicCalendarCard, MusicNewsCard } from "@/components/music/MusicNewsSection";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { calendarIdentifier, useMusicCalendar, useMusicNews } from "@/hooks/useMusicNews";

export default function MusicNewsPage() {
  const returnState = useReturnState();
  const news = useMusicNews();
  const calendar = useMusicCalendar();
  const [showAllEvents, setShowAllEvents] = useState(false);
  const visibleEvents = showAllEvents ? calendar.events : calendar.events.slice(0, 8);
  const { events: newsEvents, hasNextPage: newsHasNextPage, isFetchingNextPage: newsFetchingNext, isFetchNextPageError: newsNextError, fetchNextPage: newsFetchNext, data: newsData, incomplete: newsIncomplete, relayCount: newsRelayCount, isFetching: newsFetching } = news;

  // Filtering removes many raw posts, so keep loading older pages while the list is sparse.
  useEffect(() => {
    const pageCount = newsData?.pages.length ?? 0;
    if (newsEvents.length < 12 && newsHasNextPage && !newsFetchingNext && !newsNextError && pageCount < 5) {
      void newsFetchNext();
    }
  }, [newsEvents.length, newsHasNextPage, newsFetchingNext, newsNextError, newsData?.pages.length, newsFetchNext]);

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
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {news.events.length} news {news.events.length === 1 ? "item" : "items"} loaded
              {newsRelayCount > 0 && !newsFetching && newsIncomplete > 0 && <>. {newsIncomplete} {newsIncomplete === 1 ? "relay did" : "relays did"} not finish checking; results may be incomplete</>}
            </p>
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
