import type { Track } from '@/lib/music';
import type { PlayerState } from '@/contexts/PlayerContext';

/** Tracks that can safely join the audio queue; TuneStr and radio streams use separate players. */
export function isQueueableTrack(track: Track): boolean {
  return track.source !== 'tunestr' && track.source !== 'radio-browser';
}

export function queueableTracks(tracks: Track[]): Track[] {
  return tracks.filter(isQueueableTrack);
}

/** The player state and actions needed to start a track partway through. */
export type SeekablePlayer = Pick<PlayerState, 'queue' | 'index' | 'current' | 'seek' | 'cueQueue'>;

/**
 * Play a track from a given moment, keeping the rest of the queue after it exactly as the
 * player's `playTrack` does. A track that is already playing is simply sought; any other track
 * joins the queue and playback starts at that moment once its audio has loaded.
 */
export function playTrackFrom(player: SeekablePlayer, track: Track, seconds: number): void {
  if (!Number.isFinite(seconds)) return;
  const position = Math.max(0, seconds);
  if (player.current?.id === track.id && player.current.url === track.url) {
    player.seek(position);
    return;
  }
  const queue = player.queue;
  const hasCurrent = player.index >= 0 && player.index < queue.length;
  // The new track goes right after the one playing, or at the start when nothing is playing.
  const next = hasCurrent ? player.index + 1 : 0;
  const existing = queue.findIndex((queued, index) => index >= next && queued.id === track.id && queued.url === track.url);
  if (existing >= 0) {
    player.cueQueue(queue, existing, position, true);
  } else {
    player.cueQueue([...queue.slice(0, next), track, ...queue.slice(next)], next, position, true);
  }
}
