import type { NostrEvent } from "@nostrify/nostrify";
import { isAudiobookEvent } from "@/lib/audiobooks";
import { nip19 } from "nostr-tools";
import { sanitizeUrl } from "./sanitize";

/** Return a Podcasting 2.0 GUID if it is a single whitespace-free token. */
export function cleanPodcastGuid(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= 512 && !/\s/.test(trimmed) ? trimmed : undefined;
}

/** A universal playable audio item (music track or podcast episode). */
export function fountainShowGuid(showId: string | undefined): string | undefined {
  const guid = showId?.startsWith("fountain:show:id:") ? showId.slice("fountain:show:id:".length) : undefined;
  return guid && /^[^\s]{1,512}$/.test(guid) ? guid : undefined;
}

export interface Track {
  /** Stable id used by the player and playlists. */
  id: string;
  /** The underlying Nostr event, when the track was published on Nostr. */
  event?: NostrEvent;
  /** Nostr event kind preserved in share links when event payload is not carried. */
  eventKind?: number;
  /** External catalog tracks are not Nostr events. Local tracks are stored only in this browser. */
  source?: "wavlake" | "librivox" | "gutenberg" | "tunestr" | "fountain" | "podcast-index" | "radio-browser" | "local";
  /** Stable IndexedDB identifier for a browser-local audio file. */
  localId?: string;
  artistId?: string;
  /** Explicit Nostr identity for the artist, distinct from the event publisher. */
  artistPubkey?: string;
  /** Main Lightning address declared by the feed's Podcasting 2.0 value block (lnaddress recipient). */
  lightningAddress?: string;
  /** Stable catalog or Nostr coordinate of the parent podcast show. */
  showId?: string;
  /** Podcasting 2.0 feed GUID for the parent show, when known. */
  podcastGuid?: string;
  /** Podcasting 2.0 item GUID for this episode, when known. */
  episodeGuid?: string;
  /** Podcast Index episode identifier for restoring saved directory episodes. */
  podcastIndexEpisodeId?: number;
  /** Source music feed used by Tuniverse's feed-based artist profile. */
  podcastIndexFeedId?: number;
  /** Direct audio URL (https). */
  url: string;
  /** Alternate URLs published for the same audio file, in preference order. */
  fallbackUrls?: string[];
  /** Audio MIME type, if known. */
  mimeType?: string;
  /** Title of the track / episode. */
  title: string;
  /** Artist / creator / podcast name (freeform). */
  artist?: string;
  /** Album / release title, if the track belongs to one. */
  album?: string;
  /** Stable grouping ID for a Nostr album. */
  albumId?: string;
  /** Position within an album, when provided. */
  trackNumber?: number;
  /** Addressable event identifier (`d` tag), stable across revisions. */
  addressableId?: string;
  /** Cover art / episode image URL. */
  image?: string;
  /** Artist image URL for external catalog entries, when available. */
  artistImage?: string;
  /** Ostrify-only visibility marker; hidden events remain public on Nostr relays. */
  visibility?: "public" | "hidden";
  /** Pubkey that published the event. */
  pubkey: string;
  /** Duration in seconds, if known. */
  duration?: number;
  /** High-level category used for Spotify-style sections. */
  kind: "music" | "podcast" | "audiobook";
  /** Topic tags (from `t` tags). */
  topics: string[];
  /** Lyrics from a Nostr `lyrics` tag: inline LRC/plain text, or an https URL to a lyrics file. */
  lyrics?: string;
  /** Synced transcript or caption file (SRT, WebVTT, or JSON) for the episode/track. */
  transcriptUrl?: string;
  /** created_at timestamp. */
  createdAt: number;
}

export const AUDIO_EXT_RE = /\.(mp3|mpga|m4a|aac|wav|ogg|oga|opus|flac|weba|webm)(?:[?#].*)?$/i;

/** Local files live in this browser only and use a stable `local:<id>` URL marker. */
export const LOCAL_TRACK_URL_PREFIX = "local:";

/** Whether a track is backed by a browser-local file rather than an HTTPS source. */
export function isLocalTrack(track: { source?: Track["source"] } | undefined): boolean {
  return track?.source === "local";
}

/** The IndexedDB identifier for a local track, if it has one. */
export function localTrackId(track: Pick<Track, "source" | "localId" | "id" | "url">): string | undefined {
  if (track.source !== "local") return undefined;
  if (track.localId) return track.localId;
  if (track.id.startsWith(LOCAL_TRACK_URL_PREFIX)) return track.id.slice(LOCAL_TRACK_URL_PREFIX.length);
  if (track.url.startsWith(LOCAL_TRACK_URL_PREFIX)) return track.url.slice(LOCAL_TRACK_URL_PREFIX.length);
  return undefined;
}

/** Exclude generic social-video audio labels that usually identify voice clips, not music. */
export function isOriginalSoundTitle(title: string): boolean {
  return title.trim().toLocaleLowerCase() === "original sound";
}

function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([n]) => n === name)?.[1];
}

function allTagValues(event: NostrEvent, name: string): string[] {
  return event.tags.filter(([n]) => n === name).map((t) => t[1]).filter(Boolean);
}

function trackVisibility(event: NostrEvent): Track["visibility"] {
  return tagValue(event, "ostrify_visibility") === "hidden" ? "hidden" : "public";
}

function parseDuration(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n;
  return undefined;
}

function decodeArtistPubkey(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === "npub") return decoded.data;
    if (decoded.type === "nprofile") return decoded.data.pubkey;
  } catch {
    // Artist display names and non-Nostr identifiers aren't account references.
  }
  return undefined;
}

/** Ostrify visibility is display/discovery metadata, not access control: relay copies remain public. */
/** Read only explicitly typed artist identities, never infer from the publisher. */
function artistPubkey(event: NostrEvent, json?: Record<string, unknown>): string | undefined {
  const explicitTags = event.tags.filter(([name]) =>
    ["artist_pubkey", "artist-pubkey", "artist_npub", "artist-npub", "artistNpub"].includes(name),
  );
  for (const tag of explicitTags) {
    const decoded = decodeArtistPubkey(tag[1]);
    if (decoded) return decoded;
  }

  const artistTags = event.tags.filter(([name]) => name === "artist");
  for (const tag of artistTags) {
    const decoded = decodeArtistPubkey(tag[1]);
    if (decoded) return decoded;
  }

  const markedPubkey = event.tags.find((tag) =>
    tag[0] === "p" && !!decodeArtistPubkey(tag[1]) && tag.slice(3).some((marker) => ["artist", "performer"].includes(marker)),
  );
  const markedKey = decodeArtistPubkey(markedPubkey?.[1]);
  if (markedKey) return markedKey;

  if (!json) return undefined;
  for (const key of ["artistPubkey", "artist_pubkey", "artistNpub", "artist_npub"]) {
    const value = json[key];
    if (typeof value === "string") {
      const decoded = decodeArtistPubkey(value);
      if (decoded) return decoded;
    }
  }
  return undefined;
}

/** Extract audio URLs & metadata from an `imeta` tag (NIP-92). */
function parseImeta(tag: string[]): { url?: string; mime?: string; image?: string } {
  const out: { url?: string; mime?: string; image?: string } = {};
  for (const part of tag.slice(1)) {
    const idx = part.indexOf(" ");
    if (idx === -1) continue;
    const key = part.slice(0, idx);
    const val = part.slice(idx + 1).trim();
    if (key === "url") out.url = val;
    else if (key === "m") out.mime = val;
    else if (key === "image" || key === "thumb") out.image = val;
  }
  return out;
}

/** Keep only distinct, bounded HTTPS alternatives from untrusted metadata. */
export function sanitizeAudioFallbacks(value: unknown, primaryUrl?: string): string[] {
  if (!Array.isArray(value)) return [];
  const primary = sanitizeUrl(primaryUrl);
  const seen = new Set(primary ? [primary] : []);
  const result: string[] = [];
  for (const item of value.slice(0, 50)) {
    const url = typeof item === "string" && item.length <= 2048 ? sanitizeUrl(item) : undefined;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
    if (result.length === 5) break;
  }
  return result;
}

function isAudio(url: string | undefined, mime: string | undefined): boolean {
  if (mime?.toLowerCase().startsWith("audio/")) return true;
  if (url && AUDIO_EXT_RE.test(url)) return true;
  return false;
}

/**
 * Parse a kind:1063 (NIP-94 File Metadata) event into a Track, if it is audio.
 */
export function parseFileMetadataTrack(event: NostrEvent): Track | null {
  // Divine publishes reusable audio as kind 1063 events linked to their kind 34236
  // videos. Keep those sounds out of music discovery without filtering ordinary audio.
  const referencesShortVideo = event.tags.some(([name, value]) =>
    name === "a" && /^34236:[0-9a-f]{64}:.+$/i.test(value ?? ""),
  );
  if (referencesShortVideo) return null;

  const url = sanitizeUrl(tagValue(event, "url"));
  const mime = tagValue(event, "m");
  if (!url || !isAudio(url, mime)) return null;

  const title =
    tagValue(event, "title") ||
    tagValue(event, "name") ||
    tagValue(event, "summary") ||
    tagValue(event, "alt") ||
    (event.content || "").split("\n")[0]?.slice(0, 80) ||
    "Untitled";
  if (isOriginalSoundTitle(title)) return null;

  const image = sanitizeUrl(tagValue(event, "image") || tagValue(event, "thumb"));
  const duration = parseDuration(tagValue(event, "duration"));
  const artist = tagValue(event, "artist") || tagValue(event, "author");
  const trackNumber = parseDuration(tagValue(event, "track_number") || tagValue(event, "track"));

  return {
    id: event.id,
    event,
    url,
    fallbackUrls: sanitizeAudioFallbacks(allTagValues(event, "fallback"), url),
    mimeType: mime,
    title,
    artist,
    artistPubkey: artistPubkey(event),
    album: tagValue(event, "album") || tagValue(event, "release"),
    albumId: tagValue(event, "album_id"),
    trackNumber,
    addressableId: tagValue(event, "d"),
    image,
    pubkey: event.pubkey,
    duration,
    kind: "music",
    topics: allTagValues(event, "t").map((t) => t.toLowerCase()),
    createdAt: event.created_at,
  };
}

/** Hashtags that mark kind 1 notes as non-music (e.g. boost voice messages) and keep them out of Ostrify. */
const HIDDEN_NOTE_TOPICS: ReadonlySet<string> = new Set(["boost", "boostagram"]);

/**
 * Parse a kind:1 note into a Track if it contains an audio attachment (imeta or URL).
 */
export function parseNoteTrack(event: NostrEvent): Track | null {
  // Boostagram notes (Lightning boosts to podcasts) carry spoken voice messages, not music.
  if (allTagValues(event, "t").some((t) => HIDDEN_NOTE_TOPICS.has(t.toLowerCase()))) return null;

  let url: string | undefined;
  let mime: string | undefined;
  let image: string | undefined;

  // imeta tags first
  for (const tag of event.tags) {
    if (tag[0] !== "imeta") continue;
    const meta = parseImeta(tag);
    if (isAudio(meta.url, meta.mime)) {
      url = meta.url;
      mime = meta.mime;
      image = meta.image;
      break;
    }
  }

  // Fallback: an audio URL in the content
  if (!url) {
    const match = event.content.match(/https?:\/\/\S+/g);
    if (match) {
      for (const candidate of match) {
        const clean = candidate.replace(/[),.]+$/, "");
        if (AUDIO_EXT_RE.test(clean)) {
          url = clean;
          break;
        }
      }
    }
  }

  const safeUrl = sanitizeUrl(url);
  if (!safeUrl) return null;

  // Title: strip the audio URL from content and take the first line
  const content = event.content.replace(/https?:\/\/\S+/g, "").trim();
  const title = content.split("\n")[0]?.slice(0, 80) || "Untitled track";
  if (isOriginalSoundTitle(title)) return null;

  return {
    id: event.id,
    event,
    url: safeUrl,
    mimeType: mime,
    title,
    image: sanitizeUrl(image),
    pubkey: event.pubkey,
    kind: "music",
    topics: allTagValues(event, "t").map((t) => t.toLowerCase()),
    createdAt: event.created_at,
  };
}

/**
 * Parse a kind:54 (NIP-F4 Podcast Episode) event into a Track.
 */
export function parsePodcastEpisodeTrack(event: NostrEvent): Track | null {
  // `audio` tag: ["audio", url, optional mime]
  const audioTag = event.tags.find(([n, value]) => n === "audio" && !!sanitizeUrl(value));
  const url = sanitizeUrl(audioTag?.[1]);
  if (!url) return null;

  const title = tagValue(event, "title") || "Untitled episode";
  const image = sanitizeUrl(tagValue(event, "image"));
  const duration = parseDuration(tagValue(event, "duration"));

  return {
    id: event.id,
    event,
    url,
    mimeType: audioTag?.[2],
    title,
    image,
    pubkey: event.pubkey,
    showId: `nostr:${event.pubkey}`,
    duration,
    kind: "podcast",
    topics: allTagValues(event, "t").map((t) => t.toLowerCase()),
    createdAt: event.created_at,
  };
}

/**
 * Parse an addressable "audio track" event into a Track.
 *
 * Covers the several competing music-track kinds used across the Nostr music
 * ecosystem (Wavlake, zapstr.live, lightning.fm, Fountain, etc.):
 *   - 31337 — zapstr.live / lightning.fm (uses `media`/`url`/imeta, `subject`)
 *   - 36787 — the most consistent in the wild (`url`, `title`, `artist`)
 *   - 32123 — legacy Wavlake (JSON metadata in `content`)
 *   - 30440 — Wavlake NOM spec (`stream_url`)
 *
 * NOTE: kind 31337 in particular is heavily polluted with non-audio app data
 * (game scores, fitness trackers, etc.), so we only return a Track when we can
 * actually find a plausible audio URL.
 */
export function parseAudioTrackEvent(event: NostrEvent): Track | null {
  // Collect all candidates: an image or broken first URL must not mask later audio.
  let mime: string | undefined = tagValue(event, "m") || tagValue(event, "mime") || tagValue(event, "type");
  const candidates: { url?: string; mime?: string }[] = event.tags
    .filter(([name]) => ['url', 'stream_url', 'enclosure', 'media', 'fallback'].includes(name))
    .map((tag) => ({ url: tag[1], mime: tag[2]?.startsWith('audio/') ? tag[2] : mime }));
  let image = tagValue(event, "image") || tagValue(event, "cover") || tagValue(event, "thumb");
  let title = tagValue(event, "title") || tagValue(event, "subject") || tagValue(event, "name");
  let artist = tagValue(event, "artist") || tagValue(event, "creator") || tagValue(event, "author");
  let album = tagValue(event, "album") || tagValue(event, "release");
  let albumId = tagValue(event, "album_id");
  let trackNumber = parseDuration(tagValue(event, "track_number") || tagValue(event, "track"));
  let duration = parseDuration(tagValue(event, "duration"));

  // 2. imeta attachment (NIP-92), if present.
  for (const tag of event.tags) {
    if (tag[0] !== "imeta") continue;
    const meta = parseImeta(tag);
    if (meta.url) candidates.push({ url: meta.url, mime: meta.mime });
    image = image || meta.image;
  }

  // 3. Some kinds (e.g. legacy 32123, Wavlake NOM) put JSON metadata in content.
  if (!title && event.content.trim().startsWith("{")) {
    try {
      const json = JSON.parse(event.content) as Record<string, unknown>;
      const pick = (...keys: string[]): string | undefined => {
        for (const k of keys) {
          const v = json[k];
          if (typeof v === "string" && v) return v;
        }
        return undefined;
      };
      const jsonUrl = pick("enclosure", "url", "stream_url", "mediaUrl", "media");
      if (jsonUrl) candidates.push({ url: jsonUrl, mime: pick("type", "mimeType") });
      title = title || pick("title", "name");
      artist = artist || pick("creator", "artist", "author");
      album = album || pick("album", "release", "albumTitle");
      albumId = albumId || pick("album_id", "albumId");
      trackNumber = trackNumber ?? parseDuration(pick("track_number", "trackNumber", "track"));
      image = image || pick("image", "artwork", "cover", "artworkUrl");
      duration = duration ?? parseDuration(pick("duration"));
      if (!mime) mime = pick("type", "mimeType");
    } catch {
      // ignore malformed JSON
    }
  }

  const candidate = candidates.find((item) => {
    const safe = sanitizeUrl(item.url);
    return !!safe && isAudio(safe, item.mime || mime);
  });
  const url = candidate?.url;
  mime = candidate?.mime || mime;
  const safeUrl = sanitizeUrl(url);
  // Shared kinds can contain non-audio data, so require audio evidence.
  if (!safeUrl) return null;

  let jsonMetadata: Record<string, unknown> | undefined;
  if (event.content.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(event.content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) jsonMetadata = parsed as Record<string, unknown>;
    } catch {
      // Ignore malformed optional metadata.
    }
  }

  const trackTitle = title || "Untitled";
  if (isOriginalSoundTitle(trackTitle)) return null;

  return {
    id: event.id,
    event,
    url: safeUrl,
    fallbackUrls: sanitizeAudioFallbacks(allTagValues(event, "fallback"), safeUrl),
    mimeType: mime,
    title: trackTitle,
    artist,
    artistPubkey: artistPubkey(event, jsonMetadata),
    album,
    albumId,
    trackNumber,
    addressableId: tagValue(event, "d"),
    image: sanitizeUrl(image),
    visibility: trackVisibility(event),
    pubkey: event.pubkey,
    duration,
    kind: isAudiobookEvent(event) ? "audiobook" : "music",
    // Genre can live in `t` tags or a `c` (category) tag (zapstr) or `genre`.
    lyrics: tagValue(event, "lyrics")?.trim() || undefined,
    topics: [
      ...allTagValues(event, "t"),
      ...allTagValues(event, "c"),
      ...allTagValues(event, "genre"),
    ].map((t) => t.toLowerCase()),
    createdAt: event.created_at,
  };
}

/** Event kinds that carry addressable music-track metadata. */
export const MUSIC_TRACK_KINDS = [31337, 36787, 32123, 30440] as const;

/** Parse any supported event kind into a Track. */
export function eventToTrack(event: NostrEvent): Track | null {
  switch (event.kind) {
    case 54:
      return parsePodcastEpisodeTrack(event);
    case 1063:
      return parseFileMetadataTrack(event);
    case 1:
      return parseNoteTrack(event);
    case 36787:
      // Audiobook chapters share this kind but are kept out of every music surface.
      return isAudiobookEvent(event) ? null : parseAudioTrackEvent(event);
    case 31337:
    case 32123:
    case 30440:
      return parseAudioTrackEvent(event);
    default:
      return null;
  }
}

/** Parse an Ostrify audiobook chapter (kind 36787 marked `ostrify_type=audiobook`) into a Track. */
export function eventToAudiobookChapter(event: NostrEvent): Track | null {
  return isAudiobookEvent(event) ? parseAudioTrackEvent(event) : null;
}

/** Format seconds as m:ss or h:mm:ss. */
export function formatDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "--:--";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
  }
  return `${m}:${sec.toString().padStart(2, "0")}`;
}
