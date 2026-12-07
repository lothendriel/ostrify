import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft } from "lucide-react";
import { useSeoMeta } from "@unhead/react";
import { useFreshNostrTracks } from "@/hooks/useFreshNostrTracks";
import { usePageParam } from "@/hooks/usePageParam";
import { TrackList } from "@/components/music/TrackList";
import { Skeleton } from "@/components/ui/skeleton";

/** The page shows only the newest tracks, sorted by when they hit Nostr. */
const FRESH_TRACK_LIMIT = 25;

export default function FreshOnNostrPage() {
  const query = useFreshNostrTracks(true);
  const tracks = useMemo(() => (query.data ?? []).slice(0, FRESH_TRACK_LIMIT), [query.data]);
  const [page, setPage] = usePageParam("page");

  useSeoMeta({
    title: "Fresh on Nostr — Ostrify",
    description: "The newest tracks published across Nostr relays.",
  });

  return (
    <main className="w-full min-w-0 space-y-6 p-4 sm:p-6">
      <Link to="/" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">
        <ChevronLeft className="size-4" /> Home
      </Link>
      <header>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Fresh on Nostr</h1>
        <p className="mt-2 max-w-2xl text-muted-foreground">The newest tracks hitting the relays, across your tastes and beyond.</p>
      </header>

      {query.isError && tracks.length === 0 && (
        <div role="alert" className="rounded-lg border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">
          Could not load recent music from your relays. Try again in a moment.
        </div>
      )}

      {query.isLoading && tracks.length === 0 ? (
        <div className="space-y-2" aria-label="Loading fresh tracks">
          {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-14 w-full rounded-md" />)}
        </div>
      ) : (
        <TrackList
          tracks={tracks}
          isLoading={false}
          page={page}
          onPageChange={setPage}
          pageSize={FRESH_TRACK_LIMIT}
          bulkSelect={false}
          selectionLabel="fresh tracks"
          emptyMessage="No new tracks found right now. Results depend on your relays."
        />
      )}
    </main>
  );
}
