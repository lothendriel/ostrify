import type { Track } from "@/lib/music";

/**
 * Tags that describe where or how a track was published, not what it sounds like.
 * They are excluded when deriving genres.
 */
const NON_GENRE_TAGS = new Set([
  "music", "song", "songs", "audio", "track", "tracks", "album", "albums",
  "tunestr", "wavlake", "v4v", "value4value", "nostr", "bitcoin", "podcast",
  "livestream", "live", "stream", "video", "odysee", "drops", "ostrify",
  "new", "release", "single", "ep", "mp3", "stereo",
]);

export interface ArtistProfileDetails {
  /** Most common genre-like tags across the artist's tracks, lowercase. */
  genres: string[];
  /** Year of the earliest track publish date, or undefined if unknown. */
  firstYear?: number;
  /** Year of the latest track publish date, or undefined if unknown. */
  lastYear?: number;
}

/** Derive genres and an active-years span from an artist's published tracks. No external requests. */
export function deriveArtistProfileDetails(tracks: Track[], maxGenres = 5): ArtistProfileDetails {
  const counts = new Map<string, number>();
  let earliest = Infinity;
  let latest = 0;

  for (const track of tracks) {
    for (const raw of track.topics ?? []) {
      const tag = raw.trim().toLowerCase().replace(/^#/, "");
      if (!tag || tag.length > 40 || NON_GENRE_TAGS.has(tag)) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    if (track.createdAt > 0) {
      earliest = Math.min(earliest, track.createdAt);
      latest = Math.max(latest, track.createdAt);
    }
  }

  const genres = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxGenres)
    .map(([tag]) => tag);

  return {
    genres,
    firstYear: latest > 0 ? new Date(earliest * 1000).getUTCFullYear() : undefined,
    lastYear: latest > 0 ? new Date(latest * 1000).getUTCFullYear() : undefined,
  };
}

/** Format an active span such as "2021–2026", or a single year when only one is known. */
export function formatActiveYears(details: ArtistProfileDetails): string | undefined {
  if (!details.firstYear || !details.lastYear) return undefined;
  return details.firstYear === details.lastYear
    ? String(details.firstYear)
    : `${details.firstYear}–${details.lastYear}`;
}
