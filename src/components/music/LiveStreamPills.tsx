import { Video } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useTunestrLiveStreams } from '@/hooks/useTunestrStreams';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';

/** Compact, centered pills linking to the currently live music video streams. */
export function LiveStreamPills() {
  const { openStream } = useTunestrPlayer();
  const live = useTunestrLiveStreams(true);
  const streams = live.streams.filter(stream => stream.isLive);

  if (live.isLoading) {
    return (
      <div className="flex flex-wrap justify-center gap-2" aria-label="Loading live streams">
        {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-8 w-32 rounded-full" />)}
      </div>
    );
  }

  if (!streams.length) return null;

  return (
    <section aria-label="Live music video streams" className="flex flex-col items-center gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Live now</h2>
      <ul className="flex max-w-full flex-wrap justify-center gap-2">
        {streams.map(stream => (
          <li key={stream.id} className="min-w-0 max-w-full">
            <button
              type="button"
              onClick={() => openStream(stream)}
              aria-label={`Watch live stream: ${stream.title}`}
              title={stream.title}
              className="inline-flex max-w-full items-center gap-2 rounded-full border border-primary bg-background/80 px-3 py-1.5 text-xs font-semibold text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary"
            >
              <span className="relative flex size-2 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-red-500 opacity-75 motion-reduce:animate-none" />
                <span className="relative inline-flex size-2 rounded-full bg-red-500" />
              </span>
              <Video className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 max-w-28 truncate sm:max-w-40">{stream.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
