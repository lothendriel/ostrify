import { formatDuration, type Track } from "@/lib/music";
import { TrackArtwork } from "@/components/music/TrackArtwork";

/**
 * Cover art, title, artist, album, and length of one track, shown under the room's play button.
 * Artwork uses the shared component, so a cover that fails to load falls back to the app's own
 * placeholder instead of leaving an empty square. The room's own copy of a track carries the artwork
 * URL it was published with, and those URLs can expire or refuse hotlinked requests.
 */
export function RoomTrackCard({ track, label, priority = false }: { track: Track; label: string; priority?: boolean }) {
  const details = [track.artist, track.album].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center gap-4 rounded-xl bg-secondary/30 p-3">
      <TrackArtwork
        track={track}
        priority={priority}
        rounded="rounded-lg"
        className="size-20 sm:size-24"
      />
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">{label}</p>
        <p className="truncate text-lg font-semibold" title={track.title}>{track.title}</p>
        {details && <p className="truncate text-sm text-muted-foreground" title={details}>{details}</p>}
        {track.duration ? <p className="text-xs text-muted-foreground">{formatDuration(track.duration)}</p> : null}
      </div>
    </div>
  );
}
