import type { Track } from '@/lib/music';

/** Tracks that can safely join the audio queue; TuneStr and radio streams use separate players. */
export function isQueueableTrack(track: Track): boolean {
  return track.source !== 'tunestr' && track.source !== 'radio-browser';
}

export function queueableTracks(tracks: Track[]): Track[] {
  return tracks.filter(isQueueableTrack);
}
