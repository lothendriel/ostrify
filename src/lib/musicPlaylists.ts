import type { NostrEvent } from '@nostrify/nostrify';
import { wavlakeTrackId, wavlakeTrackUrl } from '@/hooks/useWavlake';
import { fountainTrackId, fountainTrackUrl, podcastIndexTrackId, podcastIndexTrackUrl } from '@/hooks/usePodcasts';

export const MUSIC_PLAYLIST_TOPIC = 'ostrify-music-playlist';
export const LIKED_TRACKS_IDENTIFIER = 'nostr-tunes-liked';
export const TUNESTR_FAVORITES_IDENTIFIER = 'ostrify-tunestr-recordings';
export const OTHER_STREAMS_FAVORITES_IDENTIFIER = 'ostrify-other-streams';
/** What Ostrify calls the saved list of streams from hosts other than TuneStr. */
export const OTHER_STREAMS_FAVORITES_TITLE = 'Other Saved Streams';
/** Names earlier versions of Ostrify stored in that list. Ostrify names the list, not its owner. */
const FORMER_OTHER_STREAMS_FAVORITES_TITLES = ['Other Streams'];
export const PLAYLIST_VISIBILITY_TAG = 'ostrify-visibility';

/** Known Ostrify lists include older playlists created before the music tag existed. */
export function isOstrifyMusicPlaylist(event: NostrEvent): boolean {
  const identifier = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
  return identifier === LIKED_TRACKS_IDENTIFIER || identifier === TUNESTR_FAVORITES_IDENTIFIER || identifier === OTHER_STREAMS_FAVORITES_IDENTIFIER || /^playlist-[0-9a-f]{8}$/i.test(identifier) ||
    event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC);
}

export function playlistTrackRefs(event: NostrEvent): string[] {
  return event.tags.flatMap(([name, value]) => {
    if (name === 'e' && /^[0-9a-f]{64}$/i.test(value ?? '')) return [value.toLowerCase()];
    if (name === 'a' && /^30311:[0-9a-f]{64}:.+$/i.test(value ?? '')) return [value];
    const wavlake = name === 'i' && value ? wavlakeTrackId(value) : undefined;
    const fountain = name === 'i' && value ? fountainTrackId(value) : undefined;
    return wavlake ? [wavlake] : fountain ? [fountain] : [];
  });
}

/** Whether a value is a track reference Ostrify can keep in a playlist. */
export function isSupportedPlaylistTrackId(id: string): boolean {
  return /^[0-9a-f]{64}$/i.test(id) ||
    /^(31337|36787|32123|30440|30311):[0-9a-f]{64}:.+$/i.test(id) ||
    !!wavlakeTrackUrl(id) || !!fountainTrackUrl(id) || !!podcastIndexTrackUrl(id);
}

/**
 * Track references in a playlist event, in the order they appear. Event ids stay as they are,
 * addressable tracks keep their `kind:pubkey:d` coordinate, and catalog tracks become their
 * stable Wavlake / Fountain / Podcast Index ids. This is the parser used for the user's own
 * playlists and for collaborative changes.
 */
export function playlistTrackIds(event: Pick<NostrEvent, 'tags'>): string[] {
  return event.tags.flatMap(([name, value]) => {
    if (name === 'e' && value) return [value];
    if (name === 'a' && value && /^(31337|36787|32123|30440|30311):[0-9a-f]{64}:.+$/i.test(value)) return [value];
    const wavlake = name === 'i' && value ? wavlakeTrackId(value) : undefined;
    const fountain = name === 'i' && value ? fountainTrackId(value) : undefined;
    const podcastIndex = name === 'i' && value ? podcastIndexTrackId(value) : undefined;
    return wavlake ? [wavlake] : fountain ? [fountain] : podcastIndex ? [podcastIndex] : [];
  });
}

/**
 * The name to show for a playlist. The saved list of streams from other hosts is shown with
 * Ostrify's current name when it is stored without a name or under one of its earlier names, so
 * renaming the list does not require anyone to publish a new copy of it.
 */
export function playlistDisplayName(identifier: string, storedTitle: string | undefined): string | undefined {
  if (identifier === OTHER_STREAMS_FAVORITES_IDENTIFIER) {
    const trimmed = storedTitle?.trim();
    if (!trimmed || FORMER_OTHER_STREAMS_FAVORITES_TITLES.includes(trimmed)) return OTHER_STREAMS_FAVORITES_TITLE;
  }
  return storedTitle;
}
