import { Music } from "lucide-react";
import { formatDuration, type Track } from "@/lib/music";
import { sanitizeUrl } from "@/lib/sanitize";

/** Cover art, title, artist, album, and length of one track, shown under the room's play button. */
export function RoomTrackCard({ track, label }: { track: Track; label: string }) {
  const image = sanitizeUrl(track.image);
  const details = [track.artist, track.album].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center gap-4 rounded-xl bg-secondary/30 p-3">
      {image ? (
        <img src={image} alt="" loading="lazy" className="size-20 shrink-0 rounded-lg object-cover sm:size-24" />
      ) : (
        <div aria-hidden="true" className="flex size-20 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground sm:size-24">
          <Music className="size-8" />
        </div>
      )}
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">{label}</p>
        <p className="truncate text-lg font-semibold" title={track.title}>{track.title}</p>
        {details && <p className="truncate text-sm text-muted-foreground" title={details}>{details}</p>}
        {track.duration ? <p className="text-xs text-muted-foreground">{formatDuration(track.duration)}</p> : null}
      </div>
    </div>
  );
}
