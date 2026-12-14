/**
 * Expiration for NIP-38 music statuses.
 *
 * "The expiry of the `music` status should be when the track will stop playing." A generous window used
 * to leave someone shown as listening for half an hour after they paused, closed the tab, or walked
 * away, so the window now follows the track.
 */

/** Grace on top of the remaining time, for a slow clock or a player that ends a moment late. */
export const TRACK_STATUS_BUFFER_SECONDS = 60;
/** A track whose length is unknown still expires, so a status cannot linger for hours. */
export const UNKNOWN_LENGTH_STATUS_SECONDS = 35 * 60;
/** Live and embedded video have no reliable end, so their window is refreshed while they play. */
export const VIDEO_STATUS_SECONDS = 35 * 60;

/**
 * Seconds a music status should last, counted from now. `length` and `elapsed` are both seconds into
 * the same track; a missing or nonsensical length falls back to the unknown-length window, and a track
 * already past its end still gets the buffer so the status is not born expired.
 */
export function musicStatusSeconds(length: number | undefined, elapsed: number): number {
  const position = typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
  if (typeof length !== 'number' || !Number.isFinite(length) || length <= 0) return UNKNOWN_LENGTH_STATUS_SECONDS;
  const remaining = Math.max(0, length - position);
  return Math.max(TRACK_STATUS_BUFFER_SECONDS, Math.ceil(remaining) + TRACK_STATUS_BUFFER_SECONDS);
}
