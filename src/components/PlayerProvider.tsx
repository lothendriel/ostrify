import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
// hls.js is loaded on demand (see startHls); only its type is needed here.
import type Hls from "hls.js";
import { isLocalTrack, localTrackId, sanitizeAudioFallbacks, type Track } from "@/lib/music";
import { PlayerContext, type RepeatMode, type SleepTimer } from "@/contexts/PlayerContext";
import { recordListeningSeconds, recordListeningStart } from "@/lib/listeningAnalytics";
import { sanitizeUrl } from "@/lib/sanitize";
import { getCachedLocalAudioUrl, resolveLocalAudioUrl } from "@/lib/localMusic";
import { useTracks } from "@/hooks/useTracks";
import { useWavlakeCatalog } from "@/hooks/useWavlake";
import { useFollowedArtists } from "@/hooks/useFollowedArtists";
import { followedArtistKeys } from "@/lib/smartShuffleScore";
import { fetchEngagementCounts, normalizeEngagement } from "@/lib/smartShuffleEngagement";
import { fetchLikedArtistKeys } from "@/lib/smartShuffleLiked";
import { useNostr } from "@nostrify/react";
import { fetchMusicFeedTracks, usePodcastIndexMusic } from "@/hooks/usePodcasts";
import { planSmartShuffle, smartShuffleKey, SMART_SHUFFLE_TOPUP_EVERY } from "@/lib/smartShuffle";
import { readSmartShuffleFeedback, smartShuffleBlockedArtists, markSmartDismissed, recordSmartPlay } from "@/lib/smartShuffleFeedback";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { accountStorageKey } from "@/lib/utils";
import { FLUSH_PLAYER_STATE_EVENT, isDeviceSyncApplying } from "@/lib/deviceSync";
import type { LivePlaybackState } from "@/lib/deviceLive";
import { planLiveApply } from "@/lib/liveApply";

const PLAYER_VOLUME_STORAGE_KEY = "ostrify-player-volume";
const PLAYER_STATE_STORAGE_PREFIX = "ostrify-player-state:";
const PLAYER_HISTORY_STORAGE_PREFIX = "ostrify-player-history:";
const PLAYER_SMART_SHUFFLE_STORAGE_KEY = "ostrify-player-smart-shuffle";
const AUDIOBOOK_SPEED_STORAGE_KEY = "ostrify-audiobook-speed";
const LOUDNESS_STORAGE_KEY = "ostrify-loudness-normalization";
const TRACK_FADES_STORAGE_KEY = "ostrify-track-fades";
const TRACK_FADE_SECONDS = 5;
// Bounded downloads keep optional analysis from consuming excessive bandwidth or memory.
const LOUDNESS_MAX_BYTES = 25 * 1024 * 1024;
const LOUDNESS_TARGET_DB = -18;
// Deepest reduction allowed (-20 dB). Heavily limited masters need more than a shallow cut.
const LOUDNESS_MIN_GAIN = 0.1;
const LOUDNESS_CACHE_STORAGE_KEY = "ostrify-loudness-cache";
const LOUDNESS_CACHE_LIMIT = 300;

/** Approximate perceived loudness weighting (ITU-R BS.1770 K-weighting): remove very low
 * rumble and boost the high frequencies the ear is most sensitive to. */
async function applyKWeighting(buffer: AudioBuffer): Promise<AudioBuffer> {
  if (typeof OfflineAudioContext === "undefined") return buffer;
  const offline = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  const highpass = offline.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 38;
  highpass.Q.value = 0.5;
  const shelf = offline.createBiquadFilter();
  shelf.type = "highshelf";
  shelf.frequency.value = 1681;
  shelf.gain.value = 4;
  source.connect(highpass).connect(shelf).connect(offline.destination);
  source.start();
  return offline.startRendering();
}

function readLoudnessCache(): Map<string, number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(LOUDNESS_CACHE_STORAGE_KEY) ?? "{}");
    if (parsed && typeof parsed === "object") {
      return new Map(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
    }
  } catch { /* Ignore corrupt cache and re-analyze. */ }
  return new Map();
}

function writeLoudnessCache(cache: Map<string, number>): void {
  try {
    const entries = [...cache.entries()].slice(-LOUDNESS_CACHE_LIMIT);
    window.localStorage.setItem(LOUDNESS_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* Storage full or unavailable; the in-memory cache still applies. */ }
}

/** Estimate a track's typical level from short, gated windows across the decoded file.
 * This is an approximation of BS.1770 loudness, not an EBU R128 measurement; it only reduces loud tracks, never boosts them. */
function estimateLoudnessGain(buffer: AudioBuffer): number | undefined {
  if (!buffer.length || !buffer.numberOfChannels || !buffer.sampleRate) return undefined;
  const windowSize = Math.max(1, Math.floor(buffer.sampleRate * 0.4));
  const windows = Math.ceil(buffer.length / windowSize);
  const step = Math.max(1, Math.ceil(windows / 600));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const levels: number[] = [];
  for (let w = 0; w < windows; w += step) {
    const start = w * windowSize;
    const end = Math.min(buffer.length, start + windowSize);
    let sum = 0;
    let count = 0;
    // Sampling limits CPU use for long tracks while covering the whole recording.
    for (let i = start; i < end; i += 16) {
      for (const channel of channels) { sum += channel[i] * channel[i]; count++; }
    }
    const power = count ? sum / count : 0;
    if (power > 1e-7) levels.push(power);
  }
  if (!levels.length) return undefined;
  const mean = levels.reduce((sum, level) => sum + level, 0) / levels.length;
  const gated = levels.filter(level => level >= mean / 10);
  const power = gated.reduce((sum, level) => sum + level, 0) / gated.length;
  const db = 10 * Math.log10(power);
  if (!Number.isFinite(db)) return undefined;
  return Math.max(LOUDNESS_MIN_GAIN, Math.min(1, Math.pow(10, (LOUDNESS_TARGET_DB - db) / 20)));
}

async function analyzeTrackLoudness(url: string, signal: AbortSignal): Promise<number | undefined> {
  if (typeof AudioContext === "undefined") return undefined;
  const response = await fetch(url, { signal, credentials: "omit" });
  if (!response.ok || !response.body) return undefined;
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > LOUDNESS_MAX_BYTES) {
    await response.body.cancel();
    return undefined;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LOUDNESS_MAX_BYTES) { await reader.cancel(); return undefined; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (signal.aborted || !size) return undefined;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(bytes.buffer);
    if (signal.aborted) return undefined;
    const weighted = await applyKWeighting(decoded).catch(() => decoded);
    return signal.aborted ? undefined : estimateLoudnessGain(weighted);
  } finally { void context.close().catch(() => {}); }
}
const DEFAULT_PLAYER_VOLUME = 0.8;
const PLAYER_HISTORY_LIMIT = 50;

/** Stable key for optional browser-local leveling and fades. Local files use their marker so analysis persists. */
function musicIdentity(track: Track | undefined): string | undefined {
  if (!track || track.kind !== "music" || track.source === "radio-browser") return undefined;
  if (isLocalTrack(track)) return track.url;
  return sanitizeUrl(track.url);
}

/**
 * Streams played through an HLS session (hls.js, or the browser's own HLS player) instead of as a plain
 * audio source: HLS radio stations and live stream recordings, which a plain `<audio src>` cannot demux.
 */
function isHlsStream(track: Track): boolean {
  if (isLocalTrack(track)) return false;
  if (track.mimeType === "application/vnd.apple.mpegurl") return true;
  try { return /\.m3u8$/i.test(new URL(track.url).pathname); } catch { return false; }
}

interface SavedPlayerState {
  queue: Track[];
  index: number;
  progress: number;
  isPlaying: boolean;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Smart Shuffle state and the keys of queue entries it recommended. */
  smartShuffle?: boolean;
  recommended?: string[];
  /** Why each recommended entry was chosen, keyed the same way as `recommended`. */
  reasons?: Record<string, string>;
  skipped?: string[];
}

interface LastSavedPlayerState {
  queue: Track[];
  index: number;
  progressBucket: number;
  isPlaying: boolean;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  smartShuffle?: boolean;
  recommendedKeys?: ReadonlySet<string>;
  skipped?: ReadonlySet<string>;
  reasons?: ReadonlyMap<string, string>;
}

function historyStorageKey(owner: string): string {
  return `${PLAYER_HISTORY_STORAGE_PREFIX}${owner}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function restoreTrack(value: unknown): Track | undefined {
  if (!isRecord(value)) return undefined;
  const { id, url, title, pubkey, kind, topics, createdAt } = value;
  const source = ["wavlake", "librivox", "gutenberg", "tunestr", "fountain", "podcast-index", "radio-browser", "local"].includes(String(value.source))
    ? value.source as Track["source"]
    : undefined;
  const rawLocalId = source === "local"
    ? typeof value.localId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.localId)
      ? value.localId
      : typeof id === "string" && id.startsWith("local:") && /^[A-Za-z0-9_-]{1,128}$/.test(id.slice("local:".length))
        ? id.slice("local:".length)
        : undefined
    : undefined;
  const localId = rawLocalId;
  const safeUrl = localId
    ? `local:${localId}`
    : typeof url === "string" ? sanitizeUrl(url) : undefined;
  if (
    typeof id !== "string" || !id || !safeUrl ||
    typeof title !== "string" || !title.trim() ||
    typeof pubkey !== "string" ||
    !["music", "podcast", "audiobook"].includes(String(kind)) ||
    !Array.isArray(topics) || !topics.every(topic => typeof topic === "string") ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt)
  ) return undefined;

  const duration = typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration > 0
    ? value.duration
    : undefined;
  const image = typeof value.image === "string" ? sanitizeUrl(value.image) : undefined;

  return {
    id,
    source,
    localId,
    eventKind: typeof value.eventKind === "number" && Number.isInteger(value.eventKind) && value.eventKind >= 0 && value.eventKind <= 65535 ? value.eventKind : undefined,
    addressableId: optionalString(value.addressableId),
    trackNumber: typeof value.trackNumber === "number" && Number.isFinite(value.trackNumber) && value.trackNumber > 0 ? value.trackNumber : undefined,
    artistImage: typeof value.artistImage === "string" ? sanitizeUrl(value.artistImage) : undefined,
    visibility: value.visibility === "hidden" ? "hidden" : value.visibility === "public" ? "public" : undefined,
    artistId: optionalString(value.artistId),
    artistPubkey: optionalString(value.artistPubkey),
    lightningAddress: source === 'fountain' ? optionalString(value.lightningAddress) : undefined,
    albumId: optionalString(value.albumId),
    showId: optionalString(value.showId),
    podcastIndexEpisodeId: typeof value.podcastIndexEpisodeId === "number" && Number.isFinite(value.podcastIndexEpisodeId)
      ? value.podcastIndexEpisodeId
      : undefined,
    podcastIndexFeedId: source === 'podcast-index' && kind === 'music' && typeof value.podcastIndexFeedId === 'number' && Number.isSafeInteger(value.podcastIndexFeedId) && value.podcastIndexFeedId > 0 && value.podcastIndexFeedId <= 999999999999 ? value.podcastIndexFeedId : undefined,
    url: safeUrl,
    fallbackUrls: sanitizeAudioFallbacks(value.fallbackUrls, safeUrl),
    mimeType: optionalString(value.mimeType),
    title: title.trim(),
    artist: optionalString(value.artist),
    album: optionalString(value.album),
    image,
    pubkey,
    duration,
    kind: kind as Track["kind"],
    topics: topics as string[],
    createdAt,
  };
}

function readSavedHistory(owner: string): Track[] {
  try {
    if (typeof window === "undefined") return [];
    const stored = window.localStorage.getItem(historyStorageKey(owner));
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(restoreTrack).filter((track): track is Track => track !== undefined).slice(0, PLAYER_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function serializeStoredTrack(track: Track): Record<string, unknown> {
  return {
    id: track.id,
    source: track.source,
    localId: track.localId,
    eventKind: track.eventKind ?? track.event?.kind,
    addressableId: track.addressableId,
    trackNumber: track.trackNumber,
    artistImage: track.artistImage,
    visibility: track.visibility,
    artistId: track.artistId,
    artistPubkey: track.artistPubkey,
    lightningAddress: track.lightningAddress,
    albumId: track.albumId,
    showId: track.showId,
    podcastIndexEpisodeId: track.podcastIndexEpisodeId,
    podcastIndexFeedId: track.podcastIndexFeedId,
    url: track.url,
    fallbackUrls: sanitizeAudioFallbacks(track.fallbackUrls, track.url),
    mimeType: track.mimeType,
    title: track.title,
    artist: track.artist,
    album: track.album,
    image: track.image,
    pubkey: track.pubkey,
    duration: track.duration,
    kind: track.kind,
    topics: track.topics,
    createdAt: track.createdAt,
  };
}

function writeSavedHistory(owner: string, history: Track[]): void {
  try {
    if (typeof window === "undefined") return;
    if (isDeviceSyncApplying()) return;
    const storedHistory = history.slice(0, PLAYER_HISTORY_LIMIT).map(serializeStoredTrack);
    window.localStorage.setItem(historyStorageKey(owner), JSON.stringify(storedHistory));
  } catch {
    // Listening history remains available for this session if browser storage is unavailable.
  }
}

function playerStateStorageKey(owner: string): string {
  return `${PLAYER_STATE_STORAGE_PREFIX}${owner}`;
}

function readSavedPlayerState(owner: string): SavedPlayerState | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    const stored = window.localStorage.getItem(playerStateStorageKey(owner));
    if (!stored) return undefined;
    const parsed: unknown = JSON.parse(stored);
    if (!isRecord(parsed) || !Array.isArray(parsed.queue)) return undefined;

    const index = parsed.index;
    const progress = parsed.progress;
    if (
      (parsed.queue.length === 0 && index !== -1) ||
      (parsed.queue.length > 0 && (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= parsed.queue.length)) ||
      typeof progress !== "number" || !Number.isFinite(progress) || progress < 0
    ) return undefined;
    const restored = parsed.queue.map(restoreTrack);
    const selectedIndex = index as number;
    const activeSurvived = selectedIndex >= 0 && !!restored[selectedIndex];
    // If the active item is invalid, resume at the next valid item, but paused.
    // Never move backwards into already played queue history.
    const fallbackIndex = activeSurvived ? selectedIndex : restored.findIndex((track, i) => i > selectedIndex && !!track);
    const tracks = fallbackIndex < 0 ? [] : restored.filter((track): track is Track => track !== undefined);
    const nextIndex = fallbackIndex < 0 ? -1 : restored.slice(0, fallbackIndex).filter(Boolean).length;
    const repeat: RepeatMode = parsed.repeat === "all" || parsed.repeat === "one" ? parsed.repeat : "off";
    const survivingKeys = new Set(tracks.map(smartShuffleKey));
    const recommended = Array.isArray(parsed.recommended)
      ? parsed.recommended.filter((key): key is string => typeof key === "string" && survivingKeys.has(key))
      : [];
    const recommendedSet = new Set(recommended);
    const reasons: Record<string, string> = {};
    if (isRecord(parsed.reasons)) {
      for (const [key, value] of Object.entries(parsed.reasons)) {
        // Keep only reasons that still belong to a restored recommendation, and only short strings.
        if (recommendedSet.has(key) && typeof value === "string" && value.length > 0 && value.length <= 200) reasons[key] = value;
      }
    }
    const skipped = Array.isArray(parsed.skipped)
      ? parsed.skipped.filter((key): key is string => typeof key === "string" && key.length > 0 && key.length <= 200).slice(0, 500)
      : [];
    return {
      queue: tracks,
      index: nextIndex,
      progress: activeSurvived ? progress : 0,
      isPlaying: activeSurvived && parsed.isPlaying === true,
      muted: parsed.muted === true,
      shuffle: parsed.shuffle === true,
      repeat,
      smartShuffle: parsed.smartShuffle === true,
      recommended,
      reasons,
      skipped,
    };
  } catch {
    return undefined;
  }
}

function writeSavedPlayerState(owner: string, state: SavedPlayerState | undefined): void {
  try {
    if (typeof window === "undefined") return;
    // A synced snapshot is being applied and the page is about to reload. Saving now would overwrite it.
    if (isDeviceSyncApplying()) return;
    const key = playerStateStorageKey(owner);
    if (!state) {
      window.localStorage.removeItem(key);
      return;
    }
    const serializeTrack = (track: Track): Track => ({
        id: track.id,
        source: track.source,
        localId: track.localId,
        eventKind: track.eventKind ?? track.event?.kind,
        addressableId: track.addressableId,
        trackNumber: track.trackNumber,
        artistImage: track.artistImage,
        visibility: track.visibility,
        artistId: track.artistId,
        artistPubkey: track.artistPubkey,
        lightningAddress: track.lightningAddress,
        albumId: track.albumId,
        showId: track.showId,
        podcastIndexEpisodeId: track.podcastIndexEpisodeId,
        podcastIndexFeedId: track.podcastIndexFeedId,
        url: track.url,
        fallbackUrls: sanitizeAudioFallbacks(track.fallbackUrls, track.url),
        mimeType: track.mimeType,
        title: track.title,
        artist: track.artist,
        album: track.album,
        image: track.image,
        pubkey: track.pubkey,
        duration: track.duration,
        kind: track.kind,
        topics: track.topics,
        createdAt: track.createdAt,
      });
    const persistedState: SavedPlayerState = {
      ...state,
      queue: state.queue.map(serializeTrack),
    };
    window.localStorage.setItem(key, JSON.stringify(persistedState));
  } catch {
    // Playback remains available for this session if browser storage is unavailable.
  }
}

function readSavedSmartShuffle(owner: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(accountStorageKey(window.localStorage, PLAYER_SMART_SHUFFLE_STORAGE_KEY, owner)) === "true";
  } catch {
    return false;
  }
}

function readSavedVolume(owner: string): number {
  try {
    if (typeof window === "undefined") return DEFAULT_PLAYER_VOLUME;
    const stored = window.localStorage.getItem(accountStorageKey(window.localStorage, PLAYER_VOLUME_STORAGE_KEY, owner));
    if (stored === null) return DEFAULT_PLAYER_VOLUME;

    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== "number" || !Number.isFinite(parsed)) return DEFAULT_PLAYER_VOLUME;
    return Math.min(1, Math.max(0, parsed));
  } catch {
    return DEFAULT_PLAYER_VOLUME;
  }
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? "anonymous";
  return <PlayerSession key={owner} owner={owner}>{children}</PlayerSession>;
}

function PlayerSession({ children, owner }: { children: React.ReactNode; owner: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playAttemptRef = useRef(0);
  const videoActiveRef = useRef(false);
  const [videoActive, setVideoActiveState] = useState(false);
  const autoplayEpochRef = useRef(0);
  const wantsPlaybackRef = useRef(false);
  const sourceRef = useRef<{ urls: string[]; index: number; trackId?: string }>({ urls: [], index: 0 });
  const hlsRef = useRef<{ url: string; player?: Hls; ready: boolean; failed: boolean; pending: boolean; native: boolean } | null>(null);
  // Set once the browser's own HLS player fails a stream it claimed to support. Chrome and the Android
  // WebView both answer "maybe" to canPlayType for HLS, but the native player then fails some live
  // streams (hls.js#7827), so hls.js is used for the rest of the session once that has happened.
  const nativeHlsFailedRef = useRef(false);
  const [hlsRetry, setHlsRetry] = useState(0);
  const fallbackSeekRef = useRef(0);
  const playAudioRef = useRef<(audio: HTMLAudioElement) => void>(() => {});
  if (audioRef.current === null && typeof Audio !== "undefined") {
    audioRef.current = new Audio();
  }
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      playAttemptRef.current++;
      autoplayEpochRef.current++;
      audio?.pause();
      audio?.removeAttribute("src");
      audio?.load();
    };
  }, []);

  const [initialPlayerState] = useState(() => readSavedPlayerState(owner));
  const restoredStateRef = useRef(Boolean(initialPlayerState && initialPlayerState.index >= 0 && initialPlayerState.queue[initialPlayerState.index]));
  const pendingSeekRef = useRef(initialPlayerState?.progress ?? 0);
  const lastSavedStateRef = useRef<LastSavedPlayerState | null>(null);
  const pendingAutoplayRef = useRef(initialPlayerState?.isPlaying ?? false);
  const [historyState, setHistoryState] = useState(() => ({ owner, tracks: readSavedHistory(owner) }));
  const history = useMemo(
    () => historyState.owner === owner ? historyState.tracks : readSavedHistory(owner),
    [historyState, owner],
  );
  const setHistory = useCallback((update: (tracks: Track[]) => Track[]) => {
    setHistoryState(previous => {
      const currentHistory = previous.owner === owner ? previous.tracks : readSavedHistory(owner);
      return { owner, tracks: update(currentHistory) };
    });
  }, [owner]);
  const getDeviceHistory = useCallback(
    // Local files exist only in this browser, so they are never sent to another device.
    () => history.filter(track => !isLocalTrack(track)).slice(0, PLAYER_HISTORY_LIMIT).map(serializeStoredTrack),
    [history],
  );
  const mergeDeviceHistory = useCallback((entries: unknown[]) => {
    const incoming = entries.slice(0, PLAYER_HISTORY_LIMIT).map(restoreTrack).filter((track): track is Track => track !== undefined && !isLocalTrack(track));
    if (incoming.length === 0) return;
    setHistoryState(previous => {
      const current = previous.owner === owner ? previous.tracks : readSavedHistory(owner);
      const seen = new Set(current.map(smartShuffleKey));
      const additions = incoming.filter(track => {
        const key = smartShuffleKey(track);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (additions.length === 0) return previous;
      return { owner, tracks: [...current, ...additions].slice(0, PLAYER_HISTORY_LIMIT) };
    });
  }, [owner]);
  const [queue, setQueue] = useState<Track[]>(() => initialPlayerState?.queue ?? []);
  const [index, setIndex] = useState(() => initialPlayerState?.index ?? -1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackError, setPlaybackError] = useState<string>();
  const [progress, setProgress] = useState(() => initialPlayerState?.progress ?? 0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(() => readSavedVolume(owner));
  const [loudnessNormalization, setLoudnessNormalizationState] = useState(() => {
    try { return window.localStorage.getItem(accountStorageKey(window.localStorage, LOUDNESS_STORAGE_KEY, owner)) !== "false"; } catch { return true; }
  });
  const [loudnessResult, setLoudnessResult] = useState<{ url: string; gain: number }>();
  const [loudnessCache] = useState(readLoudnessCache);
  const loudnessCacheRef = useRef(loudnessCache);
  const setLoudnessNormalization = useCallback((enabled: boolean) => {
    setLoudnessNormalizationState(enabled);
    try { window.localStorage.setItem(accountStorageKey(window.localStorage, LOUDNESS_STORAGE_KEY, owner), String(enabled)); } catch { /* Keep the session preference. */ }
  }, [owner]);
  const [trackFades, setTrackFadesState] = useState(() => {
    try { return window.localStorage.getItem(accountStorageKey(window.localStorage, TRACK_FADES_STORAGE_KEY, owner)) === "true"; } catch { return false; }
  });
  const setTrackFades = useCallback((enabled: boolean) => {
    setTrackFadesState(enabled);
    try { window.localStorage.setItem(accountStorageKey(window.localStorage, TRACK_FADES_STORAGE_KEY, owner), String(enabled)); } catch { /* Keep the session preference. */ }
  }, [owner]);
  const [muted, setMuted] = useState(() => initialPlayerState?.muted ?? false);
  const [shuffle, setShuffle] = useState(() => readSavedSmartShuffle(owner) ? false : initialPlayerState?.shuffle ?? false);
  const [repeat, setRepeat] = useState<RepeatMode>(() => initialPlayerState?.repeat ?? "off");
  // The per-account preference is the single source of truth for whether Smart Shuffle is on. The
  // saved queue snapshot must not turn it on again after the listener has turned it off.
  const [smartShuffle, setSmartShuffleState] = useState(() => readSavedSmartShuffle(owner));
  // Keys of queue entries that Smart Shuffle inserted, and artists the listener dismissed.
  const [recommendedKeys, setRecommendedKeys] = useState<ReadonlySet<string>>(() => new Set(initialPlayerState?.recommended ?? []));
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set(initialPlayerState?.skipped ?? []));
  // Session-only explanations for recommendations, keyed by queue key. Not saved with the queue.
  const [recommendationReasons, setRecommendationReasons] = useState<ReadonlyMap<string, string>>(() => new Map(Object.entries(initialPlayerState?.reasons ?? {})));
  const [audiobookSpeed, setAudiobookSpeedState] = useState(() => {
    try {
      const stored = Number(window.localStorage.getItem(AUDIOBOOK_SPEED_STORAGE_KEY));
      return stored >= 0.75 && stored <= 2 ? stored : 1;
    } catch { return 1; }
  });
  const [sleepTimer, setSleepTimerState] = useState<SleepTimer>(null);
  const sleepTimerRef = useRef<SleepTimer>(null);
  const setSleepTimer = useCallback((minutes: number | "chapter" | null) => {
    const track = queueRef.current[indexRef.current];
    const next: SleepTimer = track?.kind !== "audiobook" || videoActiveRef.current || minutes === null
      ? null
      : minutes === "chapter" ? { type: "chapter" }
      : Number.isFinite(minutes) && minutes > 0 ? { type: "deadline", endsAt: Date.now() + minutes * 60_000 } : null;
    sleepTimerRef.current = next;
    setSleepTimerState(next);
  }, []);
  const setAudiobookSpeed = useCallback((speed: number) => {
    if (!Number.isFinite(speed) || speed < 0.75 || speed > 2) return;
    setAudiobookSpeedState(speed);
    try { window.localStorage.setItem(AUDIOBOOK_SPEED_STORAGE_KEY, String(speed)); } catch { /* Keep the session preference. */ }
  }, []);
  const playerPreferencesRef = useRef({ muted, shuffle, repeat });
  playerPreferencesRef.current = { muted, shuffle, repeat };
  // Smart Shuffle fields persisted with the queue. Read from refs at write time so every
  // save path records the current recommendations, not the ones from when the effect ran.
  const smartShuffleStateRef = useRef<() => { smartShuffle: boolean; recommended: string[]; reasons: Record<string, string>; skipped: string[] }>(() => ({ smartShuffle: false, recommended: [], reasons: {}, skipped: [] }));
  const smartShuffleRef = useRef(smartShuffle);
  const recommendedKeysRef = useRef(recommendedKeys);
  const skippedRef = useRef(skipped);
  const recommendationReasonsRef = useRef(recommendationReasons);
  const setSmartShuffle = useCallback((enabled: boolean) => {
    autoplayEpochRef.current++;
    smartShuffleRef.current = enabled;
    if (enabled) smartFinishedRef.current = 0;
    if (enabled) {
      playerPreferencesRef.current = { ...playerPreferencesRef.current, shuffle: false };
      setShuffle(false);
    }
    setSmartShuffleState(enabled);
    if (!enabled) clearRecommendationsRef.current();
    try {
      window.localStorage.setItem(accountStorageKey(window.localStorage, PLAYER_SMART_SHUFFLE_STORAGE_KEY, owner), String(enabled));
    } catch {
      // The preference remains active for this session if browser storage is unavailable.
    }
  }, [owner]);
  const smartBusyRef = useRef(false);
  const smartPendingRef = useRef(false);
  const smartPendingFullRef = useRef(false);
  const smartPendingScheduledRef = useRef(false);
  // Counts tracks that finished on their own while Smart Shuffle was on; reset when it is turned on.
  const smartFinishedRef = useRef(0);
  const applyRemotePreferences = useCallback((prefs: {
    volume?: number;
    loudnessNormalization?: boolean;
    trackFades?: boolean;
    smartShuffle?: boolean;
    audiobookSpeed?: number;
  }) => {
    if (typeof prefs.volume === "number" && Number.isFinite(prefs.volume)) {
      const nextVolume = Math.min(1, Math.max(0, prefs.volume));
      setVolumeState(nextVolume);
      try { window.localStorage.setItem(accountStorageKey(window.localStorage, PLAYER_VOLUME_STORAGE_KEY, owner), JSON.stringify(nextVolume)); } catch { /* Keep the session preference. */ }
    }
    if (typeof prefs.loudnessNormalization === "boolean") {
      setLoudnessNormalizationState(prefs.loudnessNormalization);
      try { window.localStorage.setItem(accountStorageKey(window.localStorage, LOUDNESS_STORAGE_KEY, owner), String(prefs.loudnessNormalization)); } catch { /* Keep the session preference. */ }
    }
    if (typeof prefs.trackFades === "boolean") {
      setTrackFadesState(prefs.trackFades);
      try { window.localStorage.setItem(accountStorageKey(window.localStorage, TRACK_FADES_STORAGE_KEY, owner), String(prefs.trackFades)); } catch { /* Keep the session preference. */ }
    }
    if (typeof prefs.audiobookSpeed === "number" && Number.isFinite(prefs.audiobookSpeed) && prefs.audiobookSpeed >= 0.75 && prefs.audiobookSpeed <= 2) {
      setAudiobookSpeedState(prefs.audiobookSpeed);
      try { window.localStorage.setItem(AUDIOBOOK_SPEED_STORAGE_KEY, String(prefs.audiobookSpeed)); } catch { /* Keep the session preference. */ }
    }
    if (typeof prefs.smartShuffle === "boolean") {
      autoplayEpochRef.current++;
      smartShuffleRef.current = prefs.smartShuffle;
      if (prefs.smartShuffle) smartFinishedRef.current = 0;
      setSmartShuffleState(prefs.smartShuffle);
      try { window.localStorage.setItem(accountStorageKey(window.localStorage, PLAYER_SMART_SHUFFLE_STORAGE_KEY, owner), String(prefs.smartShuffle)); } catch { /* Keep the session preference. */ }
    }
  }, [owner]);
  // The source playlist: the tracks the listener started playback from. Mixing and similarity use it,
  // so they do not change as the queue shrinks.
  const sourceTracksRef = useRef<Track[]>([]);
  // Set when Smart Shuffle is turned on, so that first plan fills the whole mix.
  const planFullRef = useRef(false);
  // Set by the every-third-finished trigger: add a fixed batch, whatever the queue length.
  const scheduledRef = useRef(false);
  // Set once clearUnplayedRecommendations exists (below); lets the toggle above call it.
  const clearRecommendationsRef = useRef<() => void>(() => {});
  const queueRef = useRef(queue);
  const indexRef = useRef(index);
  const current = index >= 0 ? queue[index] : undefined;
  queueRef.current = queue;
  indexRef.current = index;
  smartShuffleRef.current = smartShuffle;
  recommendedKeysRef.current = recommendedKeys;
  skippedRef.current = skipped;
  recommendationReasonsRef.current = recommendationReasons;
  smartShuffleStateRef.current = () => ({
    smartShuffle: smartShuffleRef.current,
    recommended: [...recommendedKeysRef.current],
    reasons: Object.fromEntries(recommendationReasonsRef.current),
    skipped: [...skippedRef.current],
  });
  const handlePlaybackFailure = useCallback((audio: HTMLAudioElement, blocked = false, message?: string) => {
    const sources = sourceRef.current;
    const activeSource = sources.urls[sources.index];
    const track = queueRef.current[indexRef.current];
    const hls = hlsRef.current;
    const local = isLocalTrack(track);
    const sourceMatches = hls?.url === activeSource || (local ? audio.src === activeSource : sanitizeUrl(audio.src) === activeSource);
    if (audioRef.current !== audio || !track || sources.trackId !== track.id || !activeSource || (local ? !sourceMatches : sanitizeUrl(track.url) !== sources.urls[0] || !sourceMatches)) return;
    // A failure raised while hls.js is still loading belongs to the source it is replacing.
    if (hls?.pending) return;
    if (!blocked && hls?.native && !nativeHlsFailedRef.current) {
      // The browser claimed HLS support but its native player could not play this stream, as on the
      // Android WebView. Retry through hls.js rather than reporting a failure: the retry re-runs the
      // source effect, which now skips the native player for this stream.
      nativeHlsFailedRef.current = true;
      hls.native = false;
      hls.pending = true;
      console.warn(`[player] native HLS failed (media error ${audio.error?.code ?? "none"}); retrying with hls.js`);
      setPlaybackError(undefined);
      setHlsRetry(value => value + 1);
      return;
    }
    playAttemptRef.current++;
    if (!blocked && !hls && sources.index + 1 < sources.urls.length) {
      const position = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const shouldPlay = wantsPlaybackRef.current;
      sources.index++;
      if (position > 0) fallbackSeekRef.current = position;
      audio.src = sources.urls[sources.index];
      audio.load();
      if (shouldPlay) playAudioRef.current(audio);
      return;
    }
    wantsPlaybackRef.current = false;
    pendingAutoplayRef.current = false;
    setIsPlaying(false);
    setPlaybackError(blocked ? "Playback was blocked. Press Play to try again." : message ?? (track.source === "radio-browser" ? "Station unavailable or unsupported. Press Play to retry." : local ? "Could not play this local file. The format may not be supported by this browser." : sources.urls.length > 1 ? "Audio unavailable from its source and backups." : "Audio source unavailable. Press Play to retry."));
    const currentQueue = queueRef.current;
    const currentIndex = indexRef.current;
    if (currentQueue[currentIndex]) {
      const position = restoredStateRef.current ? pendingSeekRef.current : (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
      const preferences = playerPreferencesRef.current;
      lastSavedStateRef.current = { queue: currentQueue, index: currentIndex, progressBucket: Math.floor(position), isPlaying: false, ...preferences };
      writeSavedPlayerState(owner, { queue: currentQueue, index: currentIndex, progress: position, isPlaying: false, ...preferences, ...smartShuffleStateRef.current() });
    }
  }, [owner]);
  const playAudio = useCallback((audio: HTMLAudioElement) => {
    if (videoActiveRef.current) return;
    const attempt = ++playAttemptRef.current;
    const intendedUrl = sourceRef.current.urls[sourceRef.current.index];
    const hls = hlsRef.current;
    const track = queueRef.current[indexRef.current];
    const local = isLocalTrack(track);
    const sourceMatches = local ? audio.src === intendedUrl : sanitizeUrl(audio.src) === intendedUrl;
    if (!intendedUrl || (hls?.url !== intendedUrl && !sourceMatches)) {
      wantsPlaybackRef.current = false;
      setIsPlaying(false);
      setPlaybackError(local ? "Local file unavailable. It may have been moved out of this browser or removed from the list." : "This audio source is not a safe HTTPS URL.");
      return;
    }
    if (hls?.pending) {
      // hls.js is still downloading for this station: remember that playback is wanted,
      // and startHls starts it once the player is attached.
      wantsPlaybackRef.current = true;
      setPlaybackError(undefined);
      return;
    }
    wantsPlaybackRef.current = true;
    setPlaybackError(undefined);
    const fail = (error: unknown) => {
      if (playAttemptRef.current !== attempt || audioRef.current !== audio) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      const blocked = error instanceof DOMException && error.name === "NotAllowedError";
      handlePlaybackFailure(audio, blocked);
    };
    try {
      void audio.play().then(() => {
        if (playAttemptRef.current === attempt && audioRef.current === audio && !audio.paused) setIsPlaying(true);
      }).catch(fail);
    } catch (error) {
      fail(error);
    }
  }, [handlePlaybackFailure]);
  playAudioRef.current = playAudio;

  const setVideoActive = useCallback((active: boolean) => {
    videoActiveRef.current = active;
    setVideoActiveState(active);
    if (!active) return;
    setSleepTimer(null);
    autoplayEpochRef.current++;
    playAttemptRef.current++;
    pendingAutoplayRef.current = false;
    wantsPlaybackRef.current = false;
    audioRef.current?.pause();
    hlsRef.current?.player?.stopLoad();
    setIsPlaying(false);
  }, [setSleepTimer]);

  const stopHls = useCallback((audio: HTMLAudioElement) => {
    const session = hlsRef.current;
    if (!session) return;
    hlsRef.current = null;
    session.player?.destroy();
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }, []);

  const startHls = useCallback((audio: HTMLAudioElement, url: string, shouldPlay: boolean) => {
    stopHls(audio);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    const session: NonNullable<typeof hlsRef.current> = { url, ready: false, failed: false, pending: false, native: false };
    hlsRef.current = session;
    const failHls = (message: string) => {
      if (hlsRef.current !== session) return;
      session.pending = false;
      session.failed = true;
      handlePlaybackFailure(audio, false, message);
      audio.pause();
      session.player?.destroy();
      session.player = undefined;
    };
    // Native HLS is tried first where the browser offers it, which avoids downloading hls.js on desktop
    // Chrome and Safari; after it has failed once here, hls.js plays every stream for this session.
    if (audio.canPlayType("application/vnd.apple.mpegurl") && !nativeHlsFailedRef.current) {
      session.ready = true;
      session.native = true;
      audio.src = url;
      audio.load();
      if (shouldPlay) playAudio(audio);
    } else {
      // hls.js is about 180 KB compressed, and only HLS streams need it, so it is
      // downloaded on first use instead of on every page load.
      session.pending = true;
      void import("hls.js").then(({ default: Hls }) => {
        // Another stream was selected, or playback stopped, while hls.js was downloading.
        if (hlsRef.current !== session) return;
        session.pending = false;
        if (!Hls.isSupported()) {
          failHls("Your browser does not support this HLS stream.");
          return;
        }
        const hls = new Hls({
          enableWorker: false,
          xhrSetup: (xhr, resource) => {
            const safe = sanitizeUrl(resource);
            if (!safe) { xhr.abort(); return; }
            xhr.open("GET", safe, true);
            xhr.withCredentials = false;
          },
          fetchSetup: (context, init) => {
            const safe = sanitizeUrl(context.url);
            if (!safe) throw new Error("Unsafe HLS URL");
            return new Request(safe, { ...init, credentials: "omit", referrerPolicy: "no-referrer" });
          },
        });
        session.player = hls;
        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          if (hlsRef.current !== session) return;
          session.ready = true;
          if (!wantsPlaybackRef.current) hls.stopLoad();
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) failHls("Could not play this HLS stream. It may be offline, restricted, or incompatible. Press Play to retry.");
        });
        hls.loadSource(url);
        hls.attachMedia(audio);
        // Starts playback if it is still wanted; playAudio remembers a play pressed while
        // hls.js was downloading, and a pause in that time clears the request.
        if (wantsPlaybackRef.current) playAudio(audio);
      }, () => {
        failHls("The HLS player could not be loaded. Check the connection, then press Play to try again.");
      });
    }
    return session;
  }, [handlePlaybackFailure, playAudio, stopHls]);

  const commitQueue = useCallback((nextQueue: Track[], nextIndex: number) => {
    if (nextQueue[nextIndex]?.kind !== "audiobook") setSleepTimer(null);
    queueRef.current = nextQueue;
    indexRef.current = nextIndex;
    setQueue(nextQueue);
    setIndex(nextIndex);
  }, [setSleepTimer]);
  // Turning Smart Shuffle off removes its unplayed recommendations; the listener's own tracks stay.
  // Runs when the preference changes, after commitQueue is available.
  const clearUnplayedRecommendations = useCallback(() => {
    const keys = recommendedKeysRef.current;
    if (!keys.size) return;
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    const kept = currentQueue.filter((track, itemIndex) => itemIndex <= position || !keys.has(smartShuffleKey(track)));
    recommendedKeysRef.current = new Set();
    setRecommendedKeys(new Set());
    setRecommendationReasons(new Map());
    if (kept.length !== currentQueue.length) commitQueue(kept, position);
  }, [commitQueue]);
  clearRecommendationsRef.current = clearUnplayedRecommendations;
  const nostrTracks = useTracks({ limit: 150, enabled: false });
  const wavlake = useWavlakeCatalog(undefined, false);
  // Followed artists feed the artist-relationship signal. Fetched only when a plan runs.
  const followedArtists = useFollowedArtists(false);
  const { nostr } = useNostr();
  const tuniverseCatalog = usePodcastIndexMusic("", false);
  const recordPlayedTrack = useCallback((track: Track | undefined) => {
    if (!track) return;
    setHistory(items => items[0]?.id === track.id ? items : [track, ...items].slice(0, PLAYER_HISTORY_LIMIT));
  }, [setHistory]);

  // Analyze a separate bounded CORS fetch, never route the audible element through Web Audio.
  // Unsupported or inaccessible files play normally; radio and spoken audio are untouched.
  useEffect(() => {
    const identity = musicIdentity(current);
    if (!loudnessNormalization || !identity || !current) return;
    const cached = loudnessCacheRef.current.get(identity);
    if (cached !== undefined) { setLoudnessResult({ url: identity, gain: cached }); return; }
    const track = current;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    void (async () => {
      let sourceUrl: string | undefined;
      if (isLocalTrack(track)) {
        const id = localTrackId(track);
        sourceUrl = id ? await resolveLocalAudioUrl(id) : undefined;
      } else {
        sourceUrl = identity;
      }
      if (controller.signal.aborted || !sourceUrl) return;
      const gain = await analyzeTrackLoudness(sourceUrl, controller.signal);
      if (controller.signal.aborted || gain === undefined) return;
      const cache = loudnessCacheRef.current;
      cache.delete(identity);
      cache.set(identity, gain);
      if (cache.size > LOUDNESS_CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
      writeLoudnessCache(cache);
      setLoudnessResult({ url: identity, gain });
    })().catch(() => { /* CORS, unsupported codecs and network failures leave playback unchanged. */ })
      .finally(() => window.clearTimeout(timeout));
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [current?.url, current?.kind, current?.source, loudnessNormalization]);

  // Fade only finite music tracks, based on the media timeline rather than wall-clock
  // timers. Pauses, buffering, seeking and background tabs therefore remain safe.
  // Fade-out only when another music track (or repeat/Smart Shuffle) can follow.
  const fadeAudioRef = useRef<() => void>(() => {});
  const applyAudioVolume = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const track = queueRef.current[indexRef.current];
    const url = musicIdentity(track);
    const resultGain = loudnessResult && loudnessResult.url === url ? loudnessResult.gain : 1;
    const gain = loudnessNormalization && url ? (loudnessCacheRef.current.get(url) ?? resultGain) : 1;
    let fade = 1;
    if (trackFades && url && Number.isFinite(audio.currentTime)) {
      const position = Math.max(0, audio.currentTime);
      const finiteDuration = Number.isFinite(audio.duration) && audio.duration > 0;
      // Short tracks share their duration equally between the two ramps.
      const length = finiteDuration ? Math.min(TRACK_FADE_SECONDS, audio.duration / 2) : TRACK_FADE_SECONDS;
      const queue = queueRef.current;
      const index = indexRef.current;
      const next = queue[index + 1];
      const repeatMode = playerPreferencesRef.current.repeat;
      const canFollow = repeatMode === "one" || (playerPreferencesRef.current.shuffle && queue.length > 1
        ? queue.every(item => item.kind === "music" && item.source !== "radio-browser")
        : (next?.kind === "music" && next.source !== "radio-browser") ||
          (repeatMode === "all" && !next && queue[0]?.kind === "music" && queue[0].source !== "radio-browser") ||
          (!next && smartShuffleRef.current));
      const fadeIn = Math.min(1, position / length);
      const fadeOut = canFollow && finiteDuration ? Math.min(1, Math.max(0, (audio.duration - position) / length)) : 1;
      fade = Math.min(fadeIn, fadeOut);
    }
    audio.volume = Math.max(0, Math.min(1, volume * gain * fade));
    audio.muted = muted;
  }, [volume, muted, loudnessNormalization, loudnessResult, trackFades]);
  fadeAudioRef.current = applyAudioVolume;

  // Reset attenuation before switching sources, and update immediately when the
  // listener changes volume, mute, leveling, queue or fade preferences.
  useLayoutEffect(() => {
    applyAudioVolume();
  }, [applyAudioVolume, current?.id, current?.url, queue, index, repeat, shuffle, smartShuffle]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    let timer: number | undefined;
    const update = () => fadeAudioRef.current();
    const start = () => {
      update();
      if (timer === undefined) timer = window.setInterval(update, 50);
    };
    const stop = () => { if (timer !== undefined) window.clearInterval(timer); timer = undefined; update(); };
    audio.addEventListener("playing", start);
    audio.addEventListener("pause", stop);
    audio.addEventListener("ended", stop);
    audio.addEventListener("seeking", update);
    audio.addEventListener("seeked", update);
    audio.addEventListener("loadedmetadata", update);
    audio.addEventListener("timeupdate", update);
    audio.addEventListener("waiting", stop);
    if (!audio.paused) start();
    return () => {
      if (timer !== undefined) window.clearInterval(timer);
      audio.removeEventListener("playing", start);
      audio.removeEventListener("pause", stop);
      audio.removeEventListener("ended", stop);
      audio.removeEventListener("seeking", update);
      audio.removeEventListener("seeked", update);
      audio.removeEventListener("loadedmetadata", update);
      audio.removeEventListener("timeupdate", update);
      audio.removeEventListener("waiting", stop);
    };
  }, []);

  // Load the current audio track whenever it changes. Video streams are handled
  // by their inline video player rather than the audio queue.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!current) {
      playAttemptRef.current++;
      wantsPlaybackRef.current = false;
      sourceRef.current = { urls: [], index: 0 };
      fallbackSeekRef.current = 0;
      audio.pause();
      audio.removeAttribute("src");
      pendingAutoplayRef.current = false;
      setIsPlaying(false);
      setPlaybackError(undefined);
      setProgress(0);
      setDuration(0);
      return;
    }
    audio.playbackRate = current.kind === "audiobook" ? audiobookSpeed : 1;
    const alreadyStartedHls = isHlsStream(current) && hlsRef.current?.url === sanitizeUrl(current.url);
    if (!alreadyStartedHls) {
      playAttemptRef.current++;
      setIsPlaying(false);
      setPlaybackError(undefined);
    } else {
      setIsPlaying(!audio.paused);
    }
    setDuration(0);
    fallbackSeekRef.current = 0;
    if (!alreadyStartedHls) wantsPlaybackRef.current = restoredStateRef.current ? pendingAutoplayRef.current : true;

    const beginSource = (url: string): (() => void) => {
      sourceRef.current = { urls: [url], index: 0, trackId: current.id };
      if (audio.src !== url) {
        audio.src = url;
        audio.load();
        fadeAudioRef.current();
      } else if (!restoredStateRef.current) {
        if (current.source !== "radio-browser") {
          try { audio.currentTime = 0; } catch { /* The source may not be seekable. */ }
        }
      }
      if (restoredStateRef.current) {
        const restorePosition = () => {
          if (!restoredStateRef.current) return;
          const requestedPosition = pendingSeekRef.current;
          if (current.source !== "radio-browser" && requestedPosition > 0 && Number.isFinite(audio.duration)) {
            try { audio.currentTime = Math.min(requestedPosition, Math.max(0, audio.duration - 0.25)); } catch { /* Not seekable yet. */ }
          }
          const position = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
          setDuration(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0);
          pendingSeekRef.current = 0;
          restoredStateRef.current = false;
          const shouldResume = pendingAutoplayRef.current;
          pendingAutoplayRef.current = false;
          const preferences = playerPreferencesRef.current;
          const savedQueue = queueRef.current;
          const savedIndex = indexRef.current;
          lastSavedStateRef.current = { queue: savedQueue, index: savedIndex, progressBucket: Math.floor(position), isPlaying: shouldResume, ...preferences };
          writeSavedPlayerState(owner, { queue: savedQueue, index: savedIndex, progress: position, isPlaying: shouldResume, ...preferences, ...smartShuffleStateRef.current() });
          setProgress(position);
          if (shouldResume && audio.paused) playAudio(audio);
        };
        if (audio.readyState >= 1) restorePosition();
        else audio.addEventListener("loadedmetadata", restorePosition, { once: true });
        return () => {
          playAttemptRef.current++;
          audio.removeEventListener("loadedmetadata", restorePosition);
        };
      }
      setProgress(0);
      if (audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
      playAudio(audio);
      return () => {
        // A new HLS session may already have started synchronously from a click.
        if (!hlsRef.current) playAttemptRef.current++;
      };
    };

    if (isLocalTrack(current)) {
      const localId = localTrackId(current);
      sourceRef.current = { urls: [], index: 0, trackId: current.id };
      let cancelled = false;
      let cleanupSource: (() => void) | undefined;
      const handleMissing = () => {
        if (cancelled) return;
        playAttemptRef.current++;
        wantsPlaybackRef.current = false;
        restoredStateRef.current = false;
        pendingAutoplayRef.current = false;
        pendingSeekRef.current = 0;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        setProgress(0);
        setDuration(0);
        setPlaybackError("Local file unavailable. It may have been moved out of this browser or removed from the list.");
      };
      if (!localId) {
        handleMissing();
        return;
      }
      const startLocalUrl = (url: string) => {
        if (cancelled) return;
        cleanupSource = beginSource(url);
      };
      const cachedUrl = getCachedLocalAudioUrl(localId);
      if (cachedUrl) startLocalUrl(cachedUrl);
      else {
        void resolveLocalAudioUrl(localId).then(url => {
          if (cancelled) return;
          if (url) startLocalUrl(url);
          else handleMissing();
        }).catch(handleMissing);
      }
      return () => {
        cancelled = true;
        cleanupSource?.();
        if (!hlsRef.current) playAttemptRef.current++;
      };
    }

    const safeUrl = sanitizeUrl(current.url);
    sourceRef.current = { urls: safeUrl ? [safeUrl, ...sanitizeAudioFallbacks(current.fallbackUrls, safeUrl)] : [], index: 0, trackId: current.id };
    if (!safeUrl) {
      audio.pause();
      audio.removeAttribute("src");
      restoredStateRef.current = false;
      pendingAutoplayRef.current = false;
      pendingSeekRef.current = 0;
      setProgress(0);
      setPlaybackError("This audio source is not a safe HTTPS URL.");
      return;
    }
    if (isHlsStream(current)) {
      const shouldPlay = wantsPlaybackRef.current;
      // Radio resumes at the live edge, not at a saved position.
      restoredStateRef.current = false;
      pendingAutoplayRef.current = false;
      pendingSeekRef.current = 0;
      setProgress(0);
      // A station selected in the click handler is already attached.
      const existing = hlsRef.current;
      const session = existing?.url === safeUrl ? existing : startHls(audio, safeUrl, shouldPlay);
      return () => {
        if (hlsRef.current === session) stopHls(audio);
      };
    }
    return beginSource(safeUrl);
    // Track identity and URL determine when the audio source changes; queue edits alone must not reload it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.url, current?.mimeType, owner, playAudio, startHls, stopHls, hlsRetry]);

  // Keep listening history and playback state private to the active account.
  useEffect(() => {
    writeSavedHistory(owner, history);
  }, [owner, history]);

  // Capture the latest position and play intent before a browser refresh closes the page, and on request
  // from the device-sync Send button, so a queue change not yet written is still included in the snapshot.
  useEffect(() => {
    const saveLatestState = () => {
      const latestQueue = queueRef.current;
      const latestIndex = indexRef.current;
      if (!latestQueue[latestIndex]) return;
      const restoring = restoredStateRef.current;
      writeSavedPlayerState(owner, {
        queue: latestQueue,
        index: latestIndex,
        progress: restoring ? pendingSeekRef.current : audioRef.current?.currentTime ?? progress,
        isPlaying: restoring ? pendingAutoplayRef.current : isPlaying,
        muted,
        shuffle,
        repeat,
        ...smartShuffleStateRef.current(),
      });
    };
    window.addEventListener("pagehide", saveLatestState);
    window.addEventListener(FLUSH_PLAYER_STATE_EVENT, saveLatestState);
    return () => {
      window.removeEventListener("pagehide", saveLatestState);
      window.removeEventListener(FLUSH_PLAYER_STATE_EVENT, saveLatestState);
    };
  }, [queue, index, current, progress, owner, isPlaying, muted, shuffle, repeat]);

  // Keep player-bar state in sync with browser storage for refresh recovery.
  useEffect(() => {
    if (restoredStateRef.current) return;
    const progressBucket = Math.floor(progress);
    const previous = lastSavedStateRef.current;
    if (!current || index < 0 || queue.length === 0) {
      if (
        previous?.queue.length === 0 && previous.index === -1 && previous.progressBucket === 0 &&
        !previous.isPlaying && previous.muted === muted && previous.shuffle === shuffle && previous.repeat === repeat
      ) return;
      lastSavedStateRef.current = { queue: [], index: -1, progressBucket: 0, isPlaying: false, muted, shuffle, repeat };
      writeSavedPlayerState(owner, { queue: [], index: -1, progress: 0, isPlaying: false, muted, shuffle, repeat, ...smartShuffleStateRef.current() });
      return;
    }
    const sameQueue = previous !== null && previous.queue === queue;
    const smartState = smartShuffleStateRef.current();
    const sameRecommendations = previous !== null && previous.recommendedKeys === recommendedKeys && previous.smartShuffle === smartState.smartShuffle && previous.skipped === skipped && previous.reasons === recommendationReasons;
    if (
      previous && sameQueue && sameRecommendations && previous.index === index && previous.progressBucket === progressBucket &&
      previous.isPlaying === isPlaying && previous.muted === muted && previous.shuffle === shuffle && previous.repeat === repeat
    ) return;
    lastSavedStateRef.current = { queue, index, progressBucket, isPlaying, muted, shuffle, repeat, smartShuffle: smartState.smartShuffle, recommendedKeys, skipped, reasons: recommendationReasons };
    writeSavedPlayerState(owner, { queue, index, progress, isPlaying, muted, shuffle, repeat, ...smartState });
  }, [queue, index, current, progress, owner, isPlaying, muted, shuffle, repeat, recommendedKeys, skipped, smartShuffle, recommendationReasons]);

  // Changing speed must not reload or restart the current recording.
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = current?.kind === "audiobook" ? audiobookSpeed : 1;
  }, [audiobookSpeed, current?.kind]);

  // Deadlines use wall-clock time, including while paused or in a background tab.
  useEffect(() => {
    if (sleepTimer?.type !== "deadline") return;
    const expire = () => {
      if (sleepTimerRef.current !== sleepTimer || Date.now() < sleepTimer.endsAt) return;
      playAttemptRef.current++;
      wantsPlaybackRef.current = false;
      pendingAutoplayRef.current = false;
      audioRef.current?.pause();
      setIsPlaying(false);
      setSleepTimer(null);
    };
    const timeout = window.setTimeout(expire, Math.max(0, sleepTimer.endsAt - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => { window.clearTimeout(timeout); document.removeEventListener("visibilitychange", expire); };
  }, [sleepTimer, setSleepTimer]);

  const pickNextIndex = useCallback((fromIndex: number): number => {
    const length = queueRef.current.length;
    const { shuffle: shuffled, repeat: mode } = playerPreferencesRef.current;
    if (fromIndex < 0 || fromIndex >= length) return -1;
    if (shuffled && length > 1) return (fromIndex + 1 + Math.floor(Math.random() * (length - 1))) % length;
    if (fromIndex + 1 < length) return fromIndex + 1;
    return mode === "all" ? 0 : -1;
  }, []);

  const selectQueueIndex = useCallback((nextQueue: Track[], nextIndex: number, autoplaySameSource = true) => {
    if (videoActiveRef.current) return;
    const previousTrack = queueRef.current[indexRef.current];
    const target = nextQueue[nextIndex];
    if (!target) return;
    const sameSource = previousTrack?.id === target.id && previousTrack.url === target.url;
    if (audioRef.current && target.kind !== "audiobook") audioRef.current.playbackRate = 1;
    autoplayEpochRef.current++;
    playAttemptRef.current++;
    restoredStateRef.current = false;
    pendingSeekRef.current = 0;
    pendingAutoplayRef.current = false;
    wantsPlaybackRef.current = false;
    fallbackSeekRef.current = 0;
    setProgress(0);
    setPlaybackError(undefined);
    commitQueue(nextQueue, nextIndex);
    // Adjacent queue entries can refer to the same track, so a change of index
    // alone may not trigger the source effect.
    if (sameSource && autoplaySameSource && audioRef.current && !isHlsStream(target)) {
      try { audioRef.current.currentTime = 0; } catch { /* The media is not seekable yet. */ }
      playAudio(audioRef.current);
    }
  }, [commitQueue, playAudio]);

  const previous = useCallback(() => {
    if (videoActiveRef.current) return;
    autoplayEpochRef.current++;
    const audio = audioRef.current;
    if (restoredStateRef.current && pendingSeekRef.current > 3) {
      pendingSeekRef.current = 0;
      setProgress(0);
      return;
    }
    if (audio && audio.currentTime > 3) {
      try { audio.currentTime = 0; setProgress(0); } catch { /* This source is not seekable. */ }
      return;
    }
    const position = indexRef.current;
    if (position > 0) selectQueueIndex(queueRef.current, position - 1);
  }, [selectQueueIndex]);

  // Bounded Tuniverse sample for Smart Shuffle; failures leave the other sources in place.
  const loadTuniverseAutoplayTracks = useCallback(async (): Promise<Track[]> => {
    const catalog = await tuniverseCatalog.refetch({ throwOnError: true });
    const releases = (catalog.data ?? [])
      .filter(release => !/\b(podcast|interview|talk show)\b/i.test(release.title))
      .slice(0, 12);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    try {
      const results = await Promise.allSettled(releases.map(release => fetchMusicFeedTracks(release, controller.signal, 5)));
      return results.flatMap(result => result.status === "fulfilled" ? result.value : []);
    } finally {
      window.clearTimeout(timer);
    }
  }, [tuniverseCatalog.refetch]);

  // Smart Shuffle looks ahead: it gathers candidates and re-plans the upcoming queue so
  // recommendations are visible (marked ✨) and removable before they play. Failures
  // leave the queue as it is.
  const refreshSmartShuffle = useCallback(async () => {
    if (!smartShuffleRef.current) return;
    // A request during an in-flight pass is queued, so rapid skips or removals each get a top-up.
    // A full plan requested during a pass is kept as full, so a later refill cannot consume it.
    if (smartBusyRef.current) {
      if (planFullRef.current) smartPendingFullRef.current = true;
      if (scheduledRef.current) smartPendingScheduledRef.current = true;
      smartPendingRef.current = true;
      return;
    }
    const startingQueue = queueRef.current;
    const startingIndex = indexRef.current;
    if (startingIndex < 0 || !startingQueue[startingIndex]) return;
    smartBusyRef.current = true;
    try {
      const [nostrResult, wavlakeResult, tuniverseResult, followedResult] = await Promise.allSettled([
        nostrTracks.refetch({ throwOnError: true }),
        wavlake.refetch({ throwOnError: true }),
        loadTuniverseAutoplayTracks(),
        followedArtists.refetch({ throwOnError: true }),
      ]);
      // A failed follow lookup only removes the artist-relationship signal; the plan still runs.
      const followedRefs = followedResult.status === "fulfilled" ? followedResult.value.data ?? [] : [];
      // Play and pause do not change the queue, so they must not cancel a top-up. A change of track does.
      if (!smartShuffleRef.current || indexRef.current !== startingIndex) return;
      const candidates = [
        ...(nostrResult.status === "fulfilled" ? nostrResult.value.data ?? [] : []),
        ...(wavlakeResult.status === "fulfilled" ? wavlakeResult.value.data?.pages.flatMap(page => page.tracks) ?? [] : []),
        ...(tuniverseResult.status === "fulfilled" ? tuniverseResult.value : []),
      ].filter(track => track.kind === "music" && track.title.trim().toLocaleLowerCase() !== "original sound");
      const latest = queueRef.current;
      const played = latest.slice(0, startingIndex + 1);
      const upcoming = latest.slice(startingIndex + 1);
      const keys = recommendedKeysRef.current;
      const source = sourceTracksRef.current;
      const { upcoming: planned, added, reasons } = planSmartShuffle({
        played,
        upcoming,
        isRecommended: track => keys.has(smartShuffleKey(track)),
        sourceSize: source.length || upcoming.length,
        sourceTracks: source.length ? source : upcoming,
        candidates,
        history: history.filter(track => track.kind === "music"),
        feedback: readSmartShuffleFeedback(owner),
        blockedArtists: smartShuffleBlockedArtists(owner),
        favoriteArtists: followedArtistKeys(followedRefs),
        likedArtists: await fetchLikedArtistKeys(nostr, owner === "anonymous" ? undefined : owner),
        engagement: normalizeEngagement(await fetchEngagementCounts(nostr, candidates)),
        // Activation plans the full mix. Later triggers only refill when the queue runs low.
        refill: !planFullRef.current && !scheduledRef.current,
        scheduled: scheduledRef.current,
      });
      planFullRef.current = false;
      scheduledRef.current = false;
      const changed = planned.length !== upcoming.length || planned.some((track, offset) => track !== upcoming[offset]);
      if (!changed) return;
      const nextKeys = new Set(keys);
      for (const track of added) nextKeys.add(smartShuffleKey(track));
      recommendedKeysRef.current = nextKeys;
      setRecommendedKeys(nextKeys);
      setRecommendationReasons(previous => {
        // Keep reasons only for recommendations that are still in the queue.
        const next = new Map([...previous].filter(([key]) => nextKeys.has(key)));
        for (const [key, reason] of reasons) next.set(key, reason);
        return next;
      });
      commitQueue([...played, ...planned], startingIndex);
    } catch {
      // A failed recommendation lookup must leave the queue unchanged.
    } finally {
      smartBusyRef.current = false;
      if (smartPendingRef.current) {
        smartPendingRef.current = false;
        planFullRef.current = smartPendingFullRef.current;
        smartPendingFullRef.current = false;
        scheduledRef.current = smartPendingScheduledRef.current;
        smartPendingScheduledRef.current = false;
        void refreshSmartShuffle();
      }
    }
  }, [history, nostrTracks.refetch, wavlake.refetch, loadTuniverseAutoplayTracks, commitQueue]);

  const next = useCallback(() => {
    if (videoActiveRef.current) return;
    const nextIndex = pickNextIndex(indexRef.current);
    // End of queue is a no-op; do not falsely mark still-playing audio as paused.
    if (nextIndex >= 0) selectQueueIndex(queueRef.current, nextIndex);
    // Smart Shuffle keeps topping up while it is on, so skipping can bring in a replacement.
    void refreshSmartShuffle();
  }, [pickNextIndex, selectQueueIndex, refreshSmartShuffle]);

  // Wire up audio element events.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    let lastAnalyticsTime = audio.currentTime;
    let pendingAnalyticsSeconds = 0;
    const flushAnalytics = () => {
      if (current && pendingAnalyticsSeconds > 0) {
        recordListeningSeconds(current, pendingAnalyticsSeconds, owner);
        // Smart Shuffle learns from how far recommended tracks played; ordinary tracks are not recorded here.
        if (smartShuffleRef.current && recommendedKeysRef.current.has(smartShuffleKey(current))) {
          recordSmartPlay(current, pendingAnalyticsSeconds, current.duration, owner);
        }
      }
      pendingAnalyticsSeconds = 0;
    };
    const onTime = () => {
      const position = audio.currentTime;
      const elapsed = position - lastAnalyticsTime;
      if (!audio.paused && elapsed > 0 && elapsed <= 15) pendingAnalyticsSeconds += elapsed;
      else if (elapsed < 0 || elapsed > 15) pendingAnalyticsSeconds = 0;
      if (pendingAnalyticsSeconds >= 10) flushAnalytics();
      lastAnalyticsTime = position;
      setProgress(position);
    };
    const onDuration = () => {
      if (fallbackSeekRef.current > 0 && Number.isFinite(audio.duration) && audio.duration > 0) {
        try { audio.currentTime = Math.min(fallbackSeekRef.current, Math.max(0, audio.duration - 0.25)); } catch { /* The source may not be seekable. */ }
        fallbackSeekRef.current = 0;
      }
      setDuration(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0);
    };
    const onError = () => {
      if (wantsPlaybackRef.current && audio.error && audio.error.code !== MediaError.MEDIA_ERR_ABORTED) handlePlaybackFailure(audio);
    };
    const onPlay = () => {
      if (audio.paused) return;
      if (videoActiveRef.current) { audio.pause(); return; }
      setPlaybackError(undefined);
      setIsPlaying(true);
      lastAnalyticsTime = audio.currentTime;
      if (current) recordListeningStart(current, owner);
      recordPlayedTrack(current);
    };
    const onPause = () => {
      if (!audio.paused) return;
      const elapsed = audio.currentTime - lastAnalyticsTime;
      if (elapsed > 0 && elapsed <= 15) pendingAnalyticsSeconds += elapsed;
      flushAnalytics();
      lastAnalyticsTime = audio.currentTime;
      setIsPlaying(false);
    };
    const onEnded = () => {
      const active = queueRef.current[indexRef.current];
      if (!current || active?.id !== current.id || active.url !== current.url) return;
      if (current.source === "radio-browser") {
        setIsPlaying(false);
        setPlaybackError("This live station stopped. Press Play to reconnect.");
        return;
      }
      const timer = sleepTimerRef.current;
      if (current.kind === "audiobook" && (timer?.type === "chapter" || (timer?.type === "deadline" && Date.now() >= timer.endsAt))) {
        wantsPlaybackRef.current = false;
        pendingAutoplayRef.current = false;
        playAttemptRef.current++;
        audio.pause();
        setIsPlaying(false);
        setSleepTimer(null);
        return;
      }
      if (playerPreferencesRef.current.repeat === "one") {
        try { audio.currentTime = 0; } catch { /* The source may not be seekable. */ }
        playAudio(audio);
        return;
      }
      recordPlayedTrack(current);
      const n = pickNextIndex(indexRef.current);
      if (n === -1) {
        setIsPlaying(false);
        void refreshSmartShuffle();
      } else {
        // While Smart Shuffle is on, top up after every SMART_SHUFFLE_TOPUP_EVERY naturally finished tracks.
        // The top-up runs after the advance, so it plans against the track that is now playing.
        const shouldTopUp = smartShuffleRef.current && (smartFinishedRef.current += 1) % SMART_SHUFFLE_TOPUP_EVERY === 0;
        selectQueueIndex(queueRef.current, n);
        if (shouldTopUp) {
          scheduledRef.current = true;
          void refreshSmartShuffle();
        }
      }
    };

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("error", onError);
    audio.addEventListener("loadedmetadata", onDuration);
    audio.addEventListener("durationchange", onDuration);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    return () => {
      flushAnalytics();
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("loadedmetadata", onDuration);
      audio.removeEventListener("durationchange", onDuration);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
    };
  }, [current, recordPlayedTrack, refreshSmartShuffle, pickNextIndex, selectQueueIndex, playAudio, handlePlaybackFailure, owner, setSleepTimer]);

  const playQueue = useCallback((tracks: Track[], startIndex = 0) => {
    if (videoActiveRef.current || tracks.length === 0) return;
    autoplayEpochRef.current++;
    // Starting a list does not change the Smart Shuffle mode. It stays on or off until the listener
    // turns it off. Playing a list only sets the list that Smart Shuffle mixes from.
    // Starting a new list makes it the source playlist for Smart Shuffle.
    sourceTracksRef.current = tracks.filter(track => track.kind === "music");
    const target = Math.max(0, Math.min(Number.isFinite(startIndex) ? Math.floor(startIndex) : 0, tracks.length - 1));
    const currentTrack = queueRef.current[indexRef.current];
    const sameTrack = currentTrack?.id === tracks[target].id && currentTrack.url === tracks[target].url;
    const nextQueue = [...tracks];
    // A new list starts with the full Smart Shuffle mix when the mode is already on. Requested before
    // the queue changes, so every branch below is covered.
    if (smartShuffleRef.current) planFullRef.current = true;
    if (!sameTrack) {
      selectQueueIndex(nextQueue, target);
    } else {
      commitQueue(nextQueue, target);
      if (audioRef.current?.paused) {
        if (restoredStateRef.current) pendingAutoplayRef.current = true;
        playAudio(audioRef.current);
      }
    }
    if (smartShuffleRef.current) void refreshSmartShuffle();
  }, [commitQueue, playAudio, selectQueueIndex, refreshSmartShuffle]);

  const cueQueue = useCallback((tracks: Track[], startIndex: number, positionSeconds: number, autoplay: boolean) => {
    if (videoActiveRef.current || tracks.length === 0) return;
    const target = Math.max(0, Math.min(Number.isFinite(startIndex) ? Math.floor(startIndex) : 0, tracks.length - 1));
    const position = Number.isFinite(positionSeconds) ? Math.max(0, positionSeconds) : 0;
    const targetTrack = tracks[target];
    const currentTrack = queueRef.current[indexRef.current];
    const audio = audioRef.current;
    const sameSource = !!audio && currentTrack?.id === targetTrack.id && currentTrack.url === targetTrack.url;
    // Suppress selectQueueIndex's same-source restart so a queued cue can apply its own position and
    // play state. The source effect will not rerun when the audio element already has this source.
    selectQueueIndex([...tracks], target, false);
    if (sameSource && audio) {
      restoredStateRef.current = false;
      pendingSeekRef.current = 0;
      pendingAutoplayRef.current = false;
      wantsPlaybackRef.current = false;
      if (!isHlsStream(targetTrack)) {
        try { audio.currentTime = position; } catch { /* The media is not seekable yet. */ }
        setProgress(position);
      } else {
        setProgress(0);
      }
      if (autoplay) {
        if (isHlsStream(targetTrack)) {
          wantsPlaybackRef.current = true;
          const session = hlsRef.current;
          if (session?.player) {
            if (session.ready) session.player.startLoad(-1);
          } else if (!session?.pending) {
            audio.load();
          }
        }
        playAudio(audio);
      } else {
        audio.pause();
        hlsRef.current?.player?.stopLoad();
        setIsPlaying(false);
      }
      return;
    }
    // A change of track goes through the normal source load. The restore flags then apply the position
    // once metadata is ready and start playback only when asked, exactly as a reloaded session does.
    restoredStateRef.current = true;
    pendingSeekRef.current = position;
    pendingAutoplayRef.current = autoplay;
  }, [selectQueueIndex, playAudio]);

  const playTrack = useCallback((track: Track) => {
    if (videoActiveRef.current) return;
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    const hasCurrentTrack = position >= 0 && position < currentQueue.length;
    const existingIndex = currentQueue.findIndex((queuedTrack, queuedIndex) =>
      queuedIndex > (hasCurrentTrack ? position : -1) && queuedTrack.id === track.id && queuedTrack.url === track.url,
    );
    if (existingIndex >= 0) {
      selectQueueIndex(currentQueue, existingIndex);
      return;
    }
    const nextIndex = hasCurrentTrack ? position + 1 : 0;
    selectQueueIndex([...currentQueue.slice(0, nextIndex), track, ...currentQueue.slice(nextIndex)], nextIndex);
  }, [selectQueueIndex]);

  const playStation = useCallback((station: Track) => {
    if (videoActiveRef.current) return;
    const existing = queueRef.current;
    const position = indexRef.current;
    const before = existing.slice(0, Math.max(0, position + 1)).filter(track => track.source !== "radio-browser");
    const upcoming = existing.slice(Math.max(0, position + 1)).filter(track => track.source !== "radio-browser");
    selectQueueIndex([...before, station, ...upcoming], before.length);
    // Start directly in the click handler so browsers can honor the user gesture.
    const audio = audioRef.current;
    const url = sanitizeUrl(station.url);
    if (audio && url) {
      sourceRef.current = { urls: [url], index: 0, trackId: station.id };
      if (isHlsStream(station)) {
        wantsPlaybackRef.current = true;
        startHls(audio, url, true);
      } else {
        stopHls(audio);
        if (audio.src !== url) { audio.src = url; audio.load(); }
        playAudio(audio);
      }
    }
  }, [selectQueueIndex, playAudio, startHls, stopHls]);

  const addToQueue = useCallback((tracks: Track[]) => {
    if (tracks.length === 0) return;
    autoplayEpochRef.current++;
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    if (position >= 0 && position < currentQueue.length) commitQueue([...currentQueue, ...tracks], position);
    else selectQueueIndex([...tracks], 0);
  }, [commitQueue, selectQueueIndex]);

  const playNext = useCallback((tracks: Track[]) => {
    if (tracks.length === 0) return;
    autoplayEpochRef.current++;
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    const hasCurrentTrack = position >= 0 && position < currentQueue.length;
    const insertionIndex = hasCurrentTrack ? position + 1 : 0;
    const nextQueue = [...currentQueue.slice(0, insertionIndex), ...tracks, ...currentQueue.slice(insertionIndex)];
    if (hasCurrentTrack) commitQueue(nextQueue, position);
    else selectQueueIndex(nextQueue, 0);
  }, [commitQueue, selectQueueIndex]);

  const removeQueueItem = useCallback((queueIndex: number) => {
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    if (!Number.isInteger(queueIndex) || queueIndex < 0 || queueIndex >= currentQueue.length) return;
    autoplayEpochRef.current++;
    if (queueIndex === position) {
      if (videoActiveRef.current) return;
      // Already-played entries must not become the current track again.
      const upcoming = currentQueue.slice(queueIndex + 1);
      if (upcoming.length) selectQueueIndex(upcoming, 0);
      else {
        playAttemptRef.current++;
        restoredStateRef.current = false;
        pendingAutoplayRef.current = false;
        pendingSeekRef.current = 0;
        audioRef.current?.pause();
        setIsPlaying(false);
        setPlaybackError(undefined);
        setProgress(0);
        setDuration(0);
        commitQueue([], -1);
      }
      return;
    }
    const remaining = currentQueue.filter((_, itemIndex) => itemIndex !== queueIndex);
    commitQueue(remaining, queueIndex < position ? position - 1 : position);
    // Smart Shuffle keeps topping up while it is on, so removing a track brings in a replacement.
    void refreshSmartShuffle();
  }, [commitQueue, selectQueueIndex, refreshSmartShuffle]);

  const clearUpcomingQueue = useCallback(() => {
    autoplayEpochRef.current++;
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    if (position < 0 || position >= currentQueue.length) {
      playAttemptRef.current++;
      audioRef.current?.pause();
      restoredStateRef.current = false;
      pendingAutoplayRef.current = false;
      pendingSeekRef.current = 0;
      setProgress(0);
      setDuration(0);
      setIsPlaying(false);
      setPlaybackError(undefined);
      commitQueue([], -1);
    } else commitQueue(currentQueue.slice(0, position + 1), position);
  }, [commitQueue]);

  const moveQueueItem = useCallback((fromIndex: number, toIndex: number) => {
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) || fromIndex <= position || toIndex <= position || fromIndex < 0 || toIndex < 0 || fromIndex >= currentQueue.length || toIndex >= currentQueue.length || fromIndex === toIndex) return;
    autoplayEpochRef.current++;
    const reordered = [...currentQueue];
    const [movedTrack] = reordered.splice(fromIndex, 1);
    if (!movedTrack) return;
    reordered.splice(toIndex, 0, movedTrack);
    commitQueue(reordered, position);
  }, [commitQueue]);

  // Shuffle only the upcoming tracks. The current track and played items keep their positions.
  const shuffleUpcomingQueue = useCallback(() => {
    const currentQueue = queueRef.current;
    const position = indexRef.current;
    const upcoming = currentQueue.slice(position + 1);
    if (position < 0 || upcoming.length < 2) return;
    autoplayEpochRef.current++;
    const shuffled = [...upcoming];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    commitQueue([...currentQueue.slice(0, position + 1), ...shuffled], position);
  }, [commitQueue]);

  const togglePlay = useCallback(() => {
    if (videoActiveRef.current) return;
    const audio = audioRef.current;
    if (!audio || !queueRef.current[indexRef.current]) return;
    autoplayEpochRef.current++;
    if (audio.paused) {
      const track = queueRef.current[indexRef.current];
      if (isLocalTrack(track) && sourceRef.current.urls.length === 0) {
        // A missing local blob is retried through the normal load effect, which resolves it again.
        setHlsRetry(value => value + 1);
        return;
      }
      if (isHlsStream(track)) {
        const session = hlsRef.current;
        wantsPlaybackRef.current = true;
        setPlaybackError(undefined);
        if (!session || session.failed) {
          const url = sanitizeUrl(track.url);
          if (url) { startHls(audio, url, true); setHlsRetry(value => value + 1); }
          return;
        }
        if (session.player) {
          if (session.ready) session.player.startLoad(-1);
        } else if (!session.pending) audio.load();
      } else if (track.source === "radio-browser") {
        pendingSeekRef.current = 0;
        audio.load();
      }
      if (restoredStateRef.current) pendingAutoplayRef.current = true;
      playAudio(audio);
    } else {
      pendingAutoplayRef.current = false;
      wantsPlaybackRef.current = false;
      playAttemptRef.current++;
      audio.pause();
      hlsRef.current?.player?.stopLoad();
      setIsPlaying(false);
    }
  }, [playAudio, startHls]);

  const seek = useCallback((seconds: number) => {
    if (videoActiveRef.current) return;
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(seconds)) return;
    autoplayEpochRef.current++;
    const target = Math.max(0, Number.isFinite(audio.duration) && audio.duration > 0 ? Math.min(seconds, audio.duration) : seconds);
    if (restoredStateRef.current && audio.readyState < 1) {
      pendingSeekRef.current = target;
      setProgress(target);
      return;
    }
    try {
      audio.currentTime = target;
      setProgress(target);
    } catch { /* This source is not seekable. */ }
  }, []);

  const setVolume = useCallback((v: number) => {
    const nextVolume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : DEFAULT_PLAYER_VOLUME));
    setVolumeState(nextVolume);
    try {
      window.localStorage.setItem(accountStorageKey(window.localStorage, PLAYER_VOLUME_STORAGE_KEY, owner), JSON.stringify(nextVolume));
    } catch {
      // Volume remains functional for this session if browser storage is unavailable.
    }
    if (nextVolume > 0) setMuted(false);
  }, [owner]);

  const toggleMute = useCallback(() => {
    // A zero volume is silent too. Treat the action as unmute and restore a usable level.
    if (!muted && volume > 0) {
      setMuted(true);
      return;
    }
    setMuted(false);
    if (volume === 0) {
      setVolumeState(DEFAULT_PLAYER_VOLUME);
      try {
        window.localStorage.setItem(accountStorageKey(window.localStorage, PLAYER_VOLUME_STORAGE_KEY, owner), JSON.stringify(DEFAULT_PLAYER_VOLUME));
      } catch {
        // The restored volume remains active for this session.
      }
    }
  }, [muted, volume, owner]);
  const toggleShuffle = useCallback(() => {
    const enabled = !playerPreferencesRef.current.shuffle;
    if (enabled) setSmartShuffle(false);
    else autoplayEpochRef.current++;
    playerPreferencesRef.current = { ...playerPreferencesRef.current, shuffle: enabled };
    setShuffle(enabled);
  }, [setSmartShuffle]);
  // Cycle: off -> shuffle -> Smart Shuffle -> off.
  const cycleShuffleSmart = useCallback(() => {
    if (playerPreferencesRef.current.shuffle) {
      setSmartShuffle(true);
    } else if (smartShuffleRef.current) {
      setSmartShuffle(false);
    } else {
      autoplayEpochRef.current++;
      playerPreferencesRef.current = { ...playerPreferencesRef.current, shuffle: true };
      setShuffle(true);
    }
  }, [setSmartShuffle]);
  const dismissRecommendation = useCallback((queueIndex: number) => {
    const currentQueue = queueRef.current;
    const track = currentQueue[queueIndex];
    if (!track || !recommendedKeysRef.current.has(smartShuffleKey(track))) return;
    // "Not for me" is explicit feedback: the track is removed and never recommended again.
    markSmartDismissed(track, owner);
    // "Not for me" skips this one track: it is not planned again in this queue.
    const key = smartShuffleKey(track);
    const nextSkipped = new Set(skippedRef.current);
    nextSkipped.add(key);
    skippedRef.current = nextSkipped;
    setSkipped(nextSkipped);
    const nextKeys = new Set(recommendedKeysRef.current);
    nextKeys.delete(key);
    recommendedKeysRef.current = nextKeys;
    setRecommendedKeys(nextKeys);
    setRecommendationReasons(previous => new Map([...previous].filter(([reasonKey]) => nextKeys.has(reasonKey))));
    const position = indexRef.current;
    const remaining = currentQueue.filter((_, itemIndex) => itemIndex !== queueIndex);
    commitQueue(remaining, queueIndex < position ? position - 1 : position);
    void refreshSmartShuffle();
  }, [commitQueue, refreshSmartShuffle]);
  const setSmartShuffleAndRefresh = useCallback((enabled: boolean) => {
    setSmartShuffle(enabled);
    if (enabled) {
      planFullRef.current = true;
      void refreshSmartShuffle();
    }
  }, [setSmartShuffle, refreshSmartShuffle]);
  const cycleShuffleSmartAndRefresh = useCallback(() => {
    const wasOn = smartShuffleRef.current;
    cycleShuffleSmart();
    // Turning Smart Shuffle on must fill the full mix right away, not just top up a low queue.
    if (smartShuffleRef.current && !wasOn) planFullRef.current = true;
    if (smartShuffleRef.current) void refreshSmartShuffle();
  }, [cycleShuffleSmart, refreshSmartShuffle]);
  const cycleRepeat = useCallback(() => {
    const currentMode = playerPreferencesRef.current.repeat;
    const nextMode = currentMode === "off" ? "all" : currentMode === "all" ? "one" : "off";
    autoplayEpochRef.current++;
    playerPreferencesRef.current = { ...playerPreferencesRef.current, repeat: nextMode };
    setRepeat(nextMode);
  }, []);

  /**
   * Apply live playback state from another browser on this account.
   * The decision (ignore, clear, cue, commit, seek, toggle) is planLiveApply; this only carries it out.
   * Returns false when ignored (a video is playing here).
   */
  const applyLiveState = useCallback((remote: LivePlaybackState): boolean => {
    const tracks = remote.queue.map(restoreTrack).filter((track): track is Track => track !== undefined);
    const audio = audioRef.current;
    const plan = planLiveApply({
      videoActive: videoActiveRef.current,
      remote,
      tracks,
      currentTrack: queueRef.current[indexRef.current],
      currentIndex: indexRef.current,
      shuffle: playerPreferencesRef.current.shuffle,
      repeat: playerPreferencesRef.current.repeat,
      audio: audio
        ? {
          paused: audio.paused,
          currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
          duration: audio.duration,
        }
        : null,
      isStream: track => isHlsStream(track) || track.source === "radio-browser",
    });
    if (plan.ignored) return false;

    if (plan.shuffle !== undefined) {
      if (plan.shuffle) setSmartShuffle(false);
      else autoplayEpochRef.current++;
      playerPreferencesRef.current = { ...playerPreferencesRef.current, shuffle: plan.shuffle };
      setShuffle(plan.shuffle);
    }
    if (plan.repeat !== undefined) {
      autoplayEpochRef.current++;
      playerPreferencesRef.current = { ...playerPreferencesRef.current, repeat: plan.repeat };
      setRepeat(plan.repeat);
    }

    if (plan.clear) {
      autoplayEpochRef.current++;
      playAttemptRef.current++;
      pendingAutoplayRef.current = false;
      wantsPlaybackRef.current = false;
      if (audio) {
        audio.pause();
        hlsRef.current?.player?.stopLoad();
      }
      setIsPlaying(false);
      setProgress(0);
      commitQueue([], -1);
      return true;
    }

    if (plan.cue) {
      cueQueue(tracks, plan.cue.index, plan.cue.position, plan.cue.playing);
      return true;
    }

    if (plan.commit) commitQueue(tracks, plan.commit.index);
    if (plan.seekTo !== undefined) seek(plan.seekTo);
    if (plan.togglePlay) togglePlay();
    return true;
  }, [commitQueue, cueQueue, seek, togglePlay, setSmartShuffle]);

  const getPlaybackElement = useCallback(() => audioRef.current, []);
  // Queue positions that Smart Shuffle filled. Keys include the URL so duplicate tracks stay distinct.
  const recommendedQueueIndexes = useMemo(
    () => new Set(queue.flatMap((track, position) => recommendedKeys.has(smartShuffleKey(track)) ? [position] : [])),
    [queue, recommendedKeys],
  );

  const value = useMemo(
    () => ({
      queue,
      history,
      getDeviceHistory,
      mergeDeviceHistory,
      index,
      current,
      isPlaying,
      videoActive,
      setVideoActive,
      playbackError,
      getPlaybackElement,
      progress,
      duration,
      volume,
      muted,
      loudnessNormalization,
      setLoudnessNormalization,
      trackFades,
      setTrackFades,
      shuffle,
      repeat,
      smartShuffle,
      recommendedQueueIndexes,
      recommendationReasons,
      setSmartShuffleAndRefresh,
      dismissRecommendation,
      audiobookSpeed,
      setAudiobookSpeed,
      sleepTimer,
      setSleepTimer,
      playQueue,
      cueQueue,
      applyLiveState,
      applyRemotePreferences,
      playStation,
      playTrack,
      addToQueue,
      playNext,
      removeQueueItem,
      clearUpcomingQueue,
      moveQueueItem,
      shuffleUpcomingQueue,
      togglePlay,
      next,
      previous,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      setSmartShuffle: setSmartShuffleAndRefresh,
      cycleShuffleSmart: cycleShuffleSmartAndRefresh,
      cycleRepeat,
    }),
    [
      queue,
      history,
      getDeviceHistory,
      mergeDeviceHistory,
      index,
      current,
      isPlaying,
      videoActive,
      setVideoActive,
      playbackError,
      getPlaybackElement,
      progress,
      duration,
      volume,
      muted,
      loudnessNormalization,
      setLoudnessNormalization,
      trackFades,
      setTrackFades,
      shuffle,
      repeat,
      smartShuffle,
      recommendedQueueIndexes,
      recommendationReasons,
      setSmartShuffleAndRefresh,
      dismissRecommendation,
      audiobookSpeed,
      setAudiobookSpeed,
      sleepTimer,
      setSleepTimer,
      playQueue,
      cueQueue,
      applyLiveState,
      applyRemotePreferences,
      playStation,
      playTrack,
      addToQueue,
      playNext,
      removeQueueItem,
      clearUpcomingQueue,
      moveQueueItem,
      shuffleUpcomingQueue,
      togglePlay,
      next,
      previous,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleShuffleSmartAndRefresh,
      cycleRepeat,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
