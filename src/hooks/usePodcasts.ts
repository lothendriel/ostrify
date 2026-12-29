import { useMemo, useState } from "react";
import { useNostr } from "@nostrify/react";
import { keepPreviousData, skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { NostrEvent, NostrFilter, NPool } from "@nostrify/nostrify";
import { cleanPodcastGuid, eventToTrack, fountainShowGuid, parsePodcastEpisodeTrack, type Track } from "@/lib/music";
import { sanitizeUrl } from "@/lib/sanitize";
import { HttpStatusError } from "@/lib/httpErrors";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { queryLibraryEvents, withLibraryWrite, readLibraryForWrite, rememberLibraryWrite, recentLibraryEvent, reconcileLibraryEvent, saveLibraryCoverage, libraryReadRetryOptions, useLibraryCoverage, useLibraryRevision, nextLibraryTimestamp, libraryWriteWarning, isNewerReplaceableEvent, newestEventForCoordinate } from '@/lib/libraryQuery';
import { useToast } from '@/hooks/useToast';
import { captureDiscoveredAudioEvents } from '@/lib/audioCatalogCapture';
import { getUserDataReadRelays, normalizeRelayAddress, OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import type { AppConfig } from '@/contexts/AppContext';
import { homeSessionQueryKey } from '@/lib/homeSession';
import { outboxEventsForProfile } from '@/lib/outboxRelays';
import { categoriesForTrack, CATEGORIES } from '@/lib/categories';
import { matchesQueryTerms, queryTerms } from '@/lib/searchMatch';

export type PodcastIndexMedium = "podcast" | "music" | "audiobook" | "video";

export interface PodcastShow {
  id: string;
  title: string;
  image?: string;
  description?: string;
  publisher?: string;
  /** Nostr author pubkey; Fountain shows are external catalog entries. */
  pubkey?: string;
  source: "nostr" | "fountain" | "podcast-index";
  episodeCount?: number;
  feedGuid?: string;
  feedId?: number;
  /** Public RSS feed URL resolved from a Fountain show lookup. */
  feedUrl?: string;
  /** Public show website, when known, used to verify the show's Nostr account. */
  website?: string;
  /** Podcast Index feed medium. Music feeds are releases, not podcast shows. */
  medium?: PodcastIndexMedium;
  /** Main Lightning address from the feed's Podcasting 2.0 value block. */
  lightningAddress?: string;
  event?: NostrEvent;
}

/** A Podcast Index feed from the music category, with its numeric feed id. */
export type PodcastIndexMusicShow = PodcastShow & { medium: "music"; feedId: number };

function feedMedium(value: Record<string, unknown>): PodcastIndexMedium | undefined {
  const medium = text(value.medium)?.toLowerCase();
  return medium === "podcast" || medium === "music" || medium === "audiobook" || medium === "video" ? medium : undefined;
}

export function parsePodcastIndexShow(value: unknown): PodcastShow | null {
  if (!isRecord(value) || typeof value.id !== "number" || !Number.isInteger(value.id)) return null;
  const title = text(value.title);
  if (!title) return null;
  return {
    id: `podcast-index:${value.id}`,
    feedId: value.id,
    title,
    image: sanitizeUrl(text(value.artwork) ?? text(value.image)),
    description: text(value.description),
    publisher: text(value.author) ?? text(value.ownerName),
    feedUrl: sanitizeUrl(text(value.url)),
    website: sanitizeUrl(text(value.link)),
    feedGuid: cleanPodcastGuid(text(value.podcastGuid)),
    episodeCount: typeof value.episodeCount === "number" ? value.episodeCount : undefined,
    medium: feedMedium(value),
    lightningAddress: parsePodcastIndexLightningAddress(value.value),
    source: "podcast-index",
  };
}

/** Music-category Podcast Index feeds are labeled Music rather than Podcast shows. */
export function isPodcastIndexMusicShow(show: PodcastShow): show is PodcastIndexMusicShow {
  return show.source === "podcast-index" && show.medium === "music" && typeof show.feedId === "number";
}

/** Splits Podcast Index directory results into podcast shows and music feeds, keeping order. */
export function splitPodcastIndexShows(shows: PodcastShow[]): { shows: PodcastShow[]; music: PodcastIndexMusicShow[] } {
  const podcasts: PodcastShow[] = [];
  const music: PodcastIndexMusicShow[] = [];
  for (const show of shows) {
    if (isPodcastIndexMusicShow(show)) music.push(show);
    else podcasts.push(show);
  }
  return { shows: podcasts, music };
}

/** Hide the exact placeholder title used by test feeds, without suppressing real shows. */
export function isMockPodcastTitle(title: string): boolean {
  return title.trim().replace(/\s+/g, ' ').toLowerCase() === 'mock podcast';
}

/** Hashtags that indicate an audio track is really a podcast episode. */
const PODCAST_TOPICS = [
  "podcast",
  "podcasting",
  "podcasting20",
  "episode",
  "nostrpodcast",
  "pc20",
];

const FOUNTAIN_API = (import.meta.env.VITE_FOUNTAIN_API_URL ?? "/api/fountain").replace(/\/$/, "");
// A production build asks the Worker on the site's own address: Cloudflare's
// cache only stores the Worker's answers there, not on workers.dev.
const PODCAST_INDEX_WORKER = (import.meta.env.VITE_PODCAST_INDEX_WORKER_URL ?? (import.meta.env.PROD ? "" : "https://ostrify.lothendriel.workers.dev")).replace(/\/$/, "");
const LIGHTNING_ADDRESS_RE = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

/** Podcasting 2.0 fee flags may arrive as booleans, numbers, or strings depending on the feed. */
function isFeeRecipient(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

/**
 * Pick the main Lightning address from a Podcast Index `value` block or RSS-style
 * `valueRecipients` list. Only non-fee lnaddress recipients are usable for LNURL
 * zap payments; keysend nodes are ignored. The recipient with the largest split wins.
 */
export function parsePodcastIndexLightningAddress(value: unknown): string | undefined {
  let data = value;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(data)) return undefined;
  const model = isRecord(data.model) ? data.model : undefined;
  const modelType = text(model?.type)?.toLowerCase();
  if (modelType && modelType !== "lightning") return undefined;
  const destinations = Array.isArray(data.destinations)
    ? data.destinations
    : Array.isArray(data.valueRecipients)
      ? data.valueRecipients
      : [];
  const candidates = destinations.flatMap((destination): { address: string; split: number }[] => {
    if (!isRecord(destination)) return [];
    if (isFeeRecipient(destination.fee)) return [];
    if (text(destination.type)?.toLowerCase() !== "lnaddress") return [];
    const address = text(destination.address);
    const rawSplit = destination.split;
    const split = typeof rawSplit === "number" ? rawSplit : typeof rawSplit === "string" ? Number(rawSplit) : 0;
    return address && LIGHTNING_ADDRESS_RE.test(address) && Number.isFinite(split) && split > 0 ? [{ address, split }] : [];
  }).sort((left, right) => right.split - left.split);
  return candidates[0]?.address;
}

export interface PodcastIndexMusicRelease {
  feedId: number;
  title: string;
  artist?: string;
  image?: string;
  trackCount?: number;
  description?: string;
  website?: string;
  genres?: string[];
  language?: string;
  feedUrl?: string;
  guid?: string;
  newestItemAt?: number;
  lightningAddress?: string;
}

function parseMusicRelease(value: unknown): PodcastIndexMusicRelease | null {
  if (!isRecord(value) || value.medium !== 'music' || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id < 1 || value.id > 999999999999) return null;
  const title = text(value.title);
  if (!title) return null;
  const genres = isRecord(value.categories) ? Object.values(value.categories).flatMap(category => typeof category === 'string' && category.trim() ? [category.trim().slice(0, 100)] : []).slice(0, 12) : [];
  return { feedId: value.id, title, artist: text(value.author) ?? text(value.ownerName), image: sanitizeUrl(text(value.artwork)) ?? sanitizeUrl(text(value.image)), trackCount: typeof value.episodeCount === 'number' && Number.isFinite(value.episodeCount) ? value.episodeCount : undefined, description: text(value.description)?.slice(0, 4000), website: sanitizeUrl(text(value.link)), genres, language: text(value.language)?.slice(0, 40), feedUrl: sanitizeUrl(text(value.url)), guid: text(value.podcastGuid)?.slice(0, 128), newestItemAt: typeof value.newestItemPubdate === 'number' && Number.isFinite(value.newestItemPubdate) && value.newestItemPubdate > 0 ? value.newestItemPubdate : undefined, lightningAddress: parsePodcastIndexLightningAddress(value.value) };
}

/** A bounded sample of music feeds, or music-specific feed search results. */
export function usePodcastIndexMusic(term: string, enabled = true) {
  const normalized = term.trim();
  return useQuery({
    queryKey: ['podcast-index', 'music', normalized],
    enabled: enabled && (normalized.length === 0 || normalized.length >= 2),
    staleTime: 10 * 60 * 1000,
    queryFn: async ({ signal }): Promise<PodcastIndexMusicRelease[]> => {
      const endpoint = normalized ? `search/music/byterm?q=${encodeURIComponent(normalized)}` : 'podcasts/bymedium';
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/${endpoint}`, { signal });
      if (!response.ok) throw podcastIndexError(response, 'Loading Podcast Index music');
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.feeds)) throw new Error('Invalid Podcast Index music response');
      return data.feeds.map(parseMusicRelease).filter((release): release is PodcastIndexMusicRelease => !!release);
    },
  });
}

// Each feed is one Worker request, and the Worker's Podcast Index quota is shared by all users.
const HOME_MUSIC_FEED_LIMIT = 12;
const HOME_MUSIC_TRACKS_PER_FEED = 5;

/** Small, diverse and bounded sample for Home; failed feeds don't hide successful ones. */
export function usePodcastIndexHomeMusic(enabled: boolean, sessionScope?: string) {
  const catalog = usePodcastIndexMusic('', enabled);
  const queryClient = useQueryClient();
  const queryKey = homeSessionQueryKey(sessionScope, ['podcast-index', 'home-music']);
  const query = useQuery({
    queryKey,
    enabled: enabled && !!catalog.data,
    staleTime: sessionScope ? Infinity : 10 * 60 * 1000,
    refetchOnMount: sessionScope ? false : true,
    refetchOnWindowFocus: sessionScope ? false : undefined,
    retry: false,
    queryFn: async ({ signal }): Promise<{ tracks: Track[]; failed: number }> => {
      const candidates = (catalog.data ?? []).filter(release => !/\b(podcast|interview|talk show)\b/i.test(release.title));
      const byId = new Map<number, PodcastIndexMusicRelease>();
      // Prefer explicit genres, then add unclassified releases for General.
      for (const category of CATEGORIES.filter(category => category.id !== 'general' && category.id !== 'bitcoin')) {
        const genreFeeds = candidates.filter(release => !byId.has(release.feedId) && categoriesForTrack({ topics: release.genres ?? [] }).includes(category.id));
        for (const release of genreFeeds.slice(0, 2)) if (byId.size < HOME_MUSIC_FEED_LIMIT) byId.set(release.feedId, release);
      }
      for (const release of candidates) {
        if (byId.size >= HOME_MUSIC_FEED_LIMIT) break;
        byId.set(release.feedId, release);
      }
      const feeds = [...byId.values()];
      let failed = 0;
      const results = await Promise.allSettled(feeds.map(async release => {
          const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${release.feedId}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]) });
          if (!response.ok) throw podcastIndexError(response, 'Loading Home music');
          const data: unknown = await response.json();
          if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Invalid Podcast Index tracks response');
          return data.items.flatMap((item): Track[] => {
            if (!isRecord(item) || typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id < 1 || item.id > 999999999999) return [];
            const title = text(item.title);
            const url = sanitizeUrl(text(item.enclosureUrl));
            if (!title || !url) return [];
            return [{ id: `podcast-index:episode:id:${item.id}`, podcastIndexEpisodeId: item.id, podcastIndexFeedId: release.feedId, source: 'podcast-index', url, title, transcriptUrl: sanitizeUrl(text(item.transcriptUrl)), artist: release.artist, album: release.title, image: sanitizeUrl(text(item.image)) ?? sanitizeUrl(text(item.feedImage)) ?? release.image, lightningAddress: parsePodcastIndexLightningAddress(item.value) ?? release.lightningAddress, pubkey: '', duration: typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 ? item.duration : undefined, kind: 'music', topics: ['music', ...(release.genres ?? [])], createdAt: typeof item.datePublished === 'number' && Number.isFinite(item.datePublished) && item.datePublished > 0 ? item.datePublished : 0 }];
          }).slice(0, HOME_MUSIC_TRACKS_PER_FEED);
      }));
      if (signal.aborted) throw signal.reason;
      failed += results.filter(result => result.status === 'rejected').length;
      const tracks = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      if (feeds.length && failed === feeds.length) {
        const previous = queryClient.getQueryData<{ tracks: Track[]; failed: number }>(queryKey);
        if (previous?.tracks.length) return { tracks: previous.tracks, failed };
        throw new Error('Podcast Index music feeds are unavailable.');
      }
      const seenIds = new Set<string>();
      const seenUrls = new Set<string>();
      return { tracks: tracks.filter(track => {
        if (seenIds.has(track.id) || seenUrls.has(track.url)) return false;
        seenIds.add(track.id); seenUrls.add(track.url); return true;
      }), failed };
    },
  });
  return { ...query, catalogFailed: catalog.isError, catalogLoading: catalog.isLoading && !query.data, catalogRefetch: catalog.refetch, feedsPending: !!catalog.data && !query.data && query.isPending };
}

/** Recent playable episodes from one music feed, shaped as Ostrify tracks. */
export async function fetchMusicFeedTracks(release: PodcastIndexMusicRelease, signal: AbortSignal, limit: number): Promise<Track[]> {
  const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${release.feedId}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]) });
  if (!response.ok) throw podcastIndexError(response, 'Loading music feed');
  const data: unknown = await response.json();
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Invalid Podcast Index tracks response');
  return data.items.flatMap((item): Track[] => {
    if (!isRecord(item) || typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id < 1 || item.id > 999999999999) return [];
    const title = text(item.title);
    const url = sanitizeUrl(text(item.enclosureUrl));
    if (!title || !url) return [];
    return [{ id: `podcast-index:episode:id:${item.id}`, podcastIndexEpisodeId: item.id, podcastIndexFeedId: release.feedId, source: 'podcast-index', url, title, transcriptUrl: sanitizeUrl(text(item.transcriptUrl)), artist: release.artist, album: release.title, image: sanitizeUrl(text(item.image)) ?? sanitizeUrl(text(item.feedImage)) ?? release.image, lightningAddress: parsePodcastIndexLightningAddress(item.value) ?? release.lightningAddress, pubkey: '', duration: typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 ? item.duration : undefined, kind: 'music', topics: ['music', ...(release.genres ?? [])], createdAt: typeof item.datePublished === 'number' && Number.isFinite(item.datePublished) && item.datePublished > 0 ? item.datePublished : 0 }];
  }).slice(0, limit);
}

const CATEGORY_FEED_LIMIT = 30;
const CATEGORY_TRACKS_PER_FEED = 10;

/** Tuniverse tracks for a genre page, drawn from feeds whose genres match that genre. */
export function usePodcastIndexCategoryTracks(categoryId: string | undefined) {
  const catalog = usePodcastIndexMusic('', !!categoryId);
  return useQuery({
    queryKey: ['podcast-index', 'category-tracks', categoryId ?? ''],
    enabled: !!categoryId && !!catalog.data,
    staleTime: 10 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }): Promise<{ tracks: Track[]; failed: number }> => {
      const candidates = (catalog.data ?? []).filter(release => !/\b(podcast|interview|talk show)\b/i.test(release.title));
      const feeds = candidates.filter(release => {
        const categories = categoriesForTrack({ topics: release.genres ?? [] });
        return categoryId === 'general' ? categories.includes('general') : categories.includes(categoryId!);
      }).slice(0, CATEGORY_FEED_LIMIT);
      const results = await Promise.allSettled(feeds.map(release => fetchMusicFeedTracks(release, signal, CATEGORY_TRACKS_PER_FEED)));
      if (signal.aborted) throw signal.reason;
      const failed = results.filter(result => result.status === 'rejected').length;
      const tracks = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      const seenIds = new Set<string>();
      const seenUrls = new Set<string>();
      return { tracks: tracks.filter(track => {
        if (seenIds.has(track.id) || seenUrls.has(track.url)) return false;
        seenIds.add(track.id); seenUrls.add(track.url); return true;
      }), failed };
    },
  });
}

export function usePodcastIndexMusicRelease(feedId: number | undefined) {
  return useQuery({
    queryKey: ['podcast-index', 'music-release', feedId ?? 0],
    enabled: !!feedId && Number.isSafeInteger(feedId) && feedId > 0 && feedId <= 999999999999,
    staleTime: 10 * 60 * 1000,
    queryFn: async ({ signal }): Promise<PodcastIndexMusicRelease | null> => {
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byfeedid?id=${feedId}`, { signal });
      if (!response.ok) throw podcastIndexError(response, 'Loading release details');
      const data: unknown = await response.json();
      if (!isRecord(data)) throw new Error('Invalid Podcast Index feed response');
      return parseMusicRelease(data.feed);
    },
  });
}

export interface FountainAlbumLink { id: string; url: string }

/**
 * Optional Fountain album link for a music release, matched by podcast GUID through
 * the public lookup route. Any failure or miss resolves to null so the link is simply hidden.
 */
export function useFountainAlbumForRelease(podcastGuid: string | undefined) {
  return useQuery({
    queryKey: ['fountain', 'album-for-release', podcastGuid ?? ''],
    enabled: !!podcastGuid && EPISODE_GUID_RE.test(podcastGuid),
    staleTime: 60 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }): Promise<FountainAlbumLink | null> => {
      try {
        const response = await fetch(`${FOUNTAIN_API}/lookup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: `podcast:guid:${podcastGuid}` }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) return null;
        const data: unknown = await response.json();
        if (!isRecord(data) || !Array.isArray(data.hits)) return null;
        for (const hit of data.hits) {
          if (!isRecord(hit) || hit._type !== 'ALBUM' || hit._origin !== 'FOUNTAIN' || hit._guid !== podcastGuid) continue;
          if (typeof hit._id !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(hit._id)) continue;
          return { id: hit._id, url: `https://fountain.fm/album/${encodeURIComponent(hit._id)}` };
        }
        return null;
      } catch {
        return null;
      }
    },
  });
}

export async function searchPodcastIndexMusicFeed(term: string, release: PodcastIndexMusicRelease, signal: AbortSignal): Promise<Track[]> {
  const normalized = term.trim().toLocaleLowerCase();
  const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${release.feedId}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if (!response.ok) throw podcastIndexError(response, 'Searching tracks');
  const data: unknown = await response.json();
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Invalid Podcast Index tracks response');
  return data.items.flatMap((item): Track[] => {
    if (!isRecord(item) || typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id < 1 || item.id > 999999999999) return [];
    const title = text(item.title);
    const url = sanitizeUrl(text(item.enclosureUrl));
    if (!title || !url || !title.toLocaleLowerCase().includes(normalized)) return [];
    return [{ id: `podcast-index:episode:id:${item.id}`, podcastIndexEpisodeId: item.id, podcastIndexFeedId: release.feedId, source: 'podcast-index', url, title, transcriptUrl: sanitizeUrl(text(item.transcriptUrl)), artist: release.artist, album: release.title, image: sanitizeUrl(text(item.image)) ?? sanitizeUrl(text(item.feedImage)) ?? release.image, lightningAddress: parsePodcastIndexLightningAddress(item.value) ?? release.lightningAddress, pubkey: '', duration: typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 ? item.duration : undefined, kind: 'music', topics: ['music', ...(release.genres ?? [])], createdAt: typeof item.datePublished === 'number' && Number.isFinite(item.datePublished) ? item.datePublished : 0 }];
  });
}

export interface PodcastIndexCredit { name: string; role?: string; image?: string; website?: string; trackTitle: string }

/** Channel credits are best-effort: publishers must permit cross-origin feed access. */
export function usePodcastIndexChannelCredits(feedUrl: string | undefined) {
  return useQuery({
    queryKey: ['podcast-index', 'music-channel-credits', feedUrl ?? ''],
    enabled: !!feedUrl,
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }): Promise<PodcastIndexCredit[]> => {
      const safeUrl = sanitizeUrl(feedUrl);
      if (!safeUrl) return [];
      const response = await fetch(safeUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error('Feed credits unavailable');
      const reader = response.body?.getReader();
      if (!reader) return [];
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1_000_000) { await reader.cancel(); throw new Error('Feed is too large'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
      if (doc.querySelector('parsererror')) throw new Error('Invalid feed XML');
      const channel = doc.querySelector('channel');
      if (!channel) return [];
      return Array.from(channel.children).filter(element => element.localName === 'person' && element.namespaceURI === 'https://podcastindex.org/namespace/1.0').slice(0, 50).flatMap((person): PodcastIndexCredit[] => {
        const name = person.textContent?.trim().slice(0, 200);
        return name ? [{ name, role: person.getAttribute('role')?.trim().slice(0, 100) || undefined, image: sanitizeUrl(person.getAttribute('img')), website: sanitizeUrl(person.getAttribute('href')), trackTitle: '' }] : [];
      });
    },
  });
}

export function usePodcastIndexMusicTracks(release: PodcastIndexMusicRelease | undefined) {
  const query = useQuery({
    queryKey: ['podcast-index', 'music-tracks', release?.feedId ?? 0, release?.title ?? '', release?.artist ?? '', release?.image ?? ''],
    enabled: !!release,
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }): Promise<{ tracks: Track[]; credits: PodcastIndexCredit[] }> => {
      if (!release) return { tracks: [], credits: [] };
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${release.feedId}`, { signal });
      if (!response.ok) throw podcastIndexError(response, 'Loading release tracks');
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Invalid Podcast Index tracks response');
      const credits = data.items.flatMap((item): PodcastIndexCredit[] => {
        if (!isRecord(item) || !Array.isArray(item.persons)) return [];
        const trackTitle = text(item.title)?.slice(0, 300) ?? 'Track';
        return item.persons.slice(0, 50).flatMap((person): PodcastIndexCredit[] => {
          if (!isRecord(person)) return [];
          const name = text(person.name)?.slice(0, 200);
          return name ? [{ name, role: text(person.role)?.slice(0, 100), image: sanitizeUrl(text(person.img)), website: sanitizeUrl(text(person.href)), trackTitle }] : [];
        });
      }).slice(0, 200);
      const tracks = data.items.flatMap((value): Track[] => {
        if (!isRecord(value) || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id < 1 || value.id > 999999999999) return [];
        const url = sanitizeUrl(text(value.enclosureUrl));
        const title = text(value.title);
        if (!url || !title) return [];
        return [{ id: `podcast-index:episode:id:${value.id}`, podcastIndexEpisodeId: value.id, podcastIndexFeedId: release.feedId, source: 'podcast-index', url, title, transcriptUrl: sanitizeUrl(text(value.transcriptUrl)), artist: release.artist, album: release.title, image: sanitizeUrl(text(value.image)) ?? sanitizeUrl(text(value.feedImage)) ?? release.image, lightningAddress: parsePodcastIndexLightningAddress(value.value) ?? release.lightningAddress, pubkey: '', duration: typeof value.duration === 'number' && Number.isFinite(value.duration) && value.duration > 0 ? value.duration : undefined, trackNumber: typeof value.episode === 'number' && Number.isFinite(value.episode) && value.episode > 0 ? value.episode : undefined, kind: 'music', topics: ['music'], createdAt: typeof value.datePublished === 'number' && Number.isFinite(value.datePublished) ? value.datePublished : 0 }];
      }).sort((a, b) => a.trackNumber !== undefined && b.trackNumber !== undefined ? a.trackNumber - b.trackNumber : a.trackNumber !== undefined ? -1 : b.trackNumber !== undefined ? 1 : 0);
      return { tracks, credits };
    },
  });
  return { ...query, data: query.data?.tracks, credits: query.data?.credits };
}

function podcastIndexError(response: Response, operation: string): Error {
  if (response.status === 429) return new HttpStatusError(`${operation} is busy right now (too many requests). Wait a minute and try again`, response.status);
  return new HttpStatusError(`${operation} failed with HTTP ${response.status}. Check the Ostrify Worker configuration.`, response.status);
}

type FountainFailureCategory = "timeout" | "network" | "rate-limit" | "server" | "http" | "response" | "unknown";

interface FountainLookupFailure {
  category: FountainFailureCategory;
  status?: number;
}

class FountainLookupError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = "FountainLookupError";
  }
}

function describeFountainFailure(error: unknown): FountainLookupFailure {
  if (error instanceof FountainLookupError) {
    if (error.status === 408) return { category: "timeout", status: error.status };
    if (error.status === 429) return { category: "rate-limit", status: error.status };
    if (error.status !== undefined && error.status >= 500) return { category: "server", status: error.status };
    if (error.status !== undefined && error.status >= 400) return { category: "http", status: error.status };
  }
  if (error instanceof DOMException && error.name === "TimeoutError") return { category: "timeout" };
  if (error instanceof TypeError) return { category: "network" };
  if (error instanceof SyntaxError) return { category: "response" };
  return { category: "unknown" };
}

function summarizeFountainFailures(failures: FountainLookupFailure[]): string {
  const labels: Record<FountainFailureCategory, string> = {
    timeout: "timed out",
    network: "network error",
    "rate-limit": "rate limited",
    server: "server error",
    http: "HTTP error",
    response: "invalid response",
    unknown: "unexpected error",
  };
  const counts = new Map<FountainFailureCategory, number>();
  for (const failure of failures) counts.set(failure.category, (counts.get(failure.category) ?? 0) + 1);
  return [...counts.entries()].map(([category, count]) => `${count} ${labels[category]}${count === 1 ? "" : "s"}`).join(", ");
}

function isTransientFountainLookupError(error: unknown): boolean {
  if (error instanceof FountainLookupError) return error.status === 408 || error.status === 429 || (error.status !== undefined && error.status >= 500);
  if (error instanceof SyntaxError) return false;
  return error instanceof TypeError || error instanceof DOMException && error.name === "TimeoutError";
}

function fountainRetryDelay(error: unknown, fallbackMs: number): number {
  if (!(error instanceof FountainLookupError) || error.retryAfterMs === undefined) return fallbackMs;
  return Math.min(error.retryAfterMs, 5_000);
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("Retry-After");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : undefined;
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
      clearTimeout(timeout);
      reject(signal.reason);
    };
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function withFountainLookupRetries<T>(operation: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation(AbortSignal.any([signal, AbortSignal.timeout(FOUNTAIN_LOOKUP_TIMEOUT_MS)]));
    } catch (error) {
      const defaultDelay = FOUNTAIN_LOOKUP_RETRY_DELAYS_MS[attempt];
      if (signal.aborted || defaultDelay === undefined || !isTransientFountainLookupError(error)) throw error;
      await waitForRetry(fountainRetryDelay(error, defaultDelay), signal);
    }
  }
}

interface FountainLookupCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const fountainLookupCache = new Map<string, FountainLookupCacheEntry<PodcastShow | Track | null>>();
const fountainLookupInFlight = new Map<string, Promise<PodcastShow | Track | null>>();

function readFountainLookupCache<T extends PodcastShow | Track>(key: string): { found: boolean; value?: T | null } {
  const entry = fountainLookupCache.get(key);
  if (!entry) return { found: false };
  if (entry.expiresAt <= Date.now()) {
    fountainLookupCache.delete(key);
    return { found: false };
  }
  return { found: true, value: entry.value as T | null };
}

function writeFountainLookupCache<T extends PodcastShow | Track>(key: string, value: T | null): void {
  const ttl = value ? FOUNTAIN_LOOKUP_CACHE_TTL_MS : FOUNTAIN_LOOKUP_MISS_TTL_MS;
  fountainLookupCache.delete(key);
  fountainLookupCache.set(key, { value, expiresAt: Date.now() + ttl });
  while (fountainLookupCache.size > FOUNTAIN_LOOKUP_CACHE_MAX_ENTRIES) {
    const oldestKey = fountainLookupCache.keys().next().value;
    if (oldestKey === undefined) break;
    fountainLookupCache.delete(oldestKey);
  }
}

function waitForLookupWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function withFountainLookupCache<T extends PodcastShow | Track>(
  key: string,
  signal: AbortSignal,
  lookup: (signal: AbortSignal) => Promise<T | null>,
): Promise<T | null> {
  const cached = readFountainLookupCache<T>(key);
  if (cached.found) return cached.value ?? null;

  if (signal.aborted) throw signal.reason;
  let pending = fountainLookupInFlight.get(key);
  if (!pending) {
    // The shared request has its own lifetime so a page giving up doesn't cancel
    // it for other callers or discard a result that can still be cached.
    const sharedSignal = AbortSignal.timeout(FOUNTAIN_LOOKUP_SHARED_TIMEOUT_MS);
    const created: Promise<PodcastShow | Track | null> = lookup(sharedSignal)
      .then(value => {
        writeFountainLookupCache(key, value);
        return value;
      })
      .finally(() => {
        if (fountainLookupInFlight.get(key) === created) fountainLookupInFlight.delete(key);
      });
    fountainLookupInFlight.set(key, created);
    pending = created;
  }
  return await waitForLookupWithSignal(pending, signal) as T | null;
}

const EPISODE_GUID_RE = /^[^\s]{1,512}$/;
const NOSTR_SHOW_PAGE_SIZE = 120;
// First page only: small enough to render quickly, since the Top shows section shows 8 at a time.
const NOSTR_SHOW_FIRST_PAGE_SIZE = 40;
// Bounds for untrusted relay data: author fan-out per page, metadata lookups per request,
// how long a metadata result is reused, and how much text a show may carry.
const NOSTR_SHOW_AUTHOR_CAP = 300;
const NOSTR_SHOW_METADATA_BATCH = 50;
const NOSTR_SHOW_METADATA_TTL_MS = 10 * 60 * 1000;
const NOSTR_SHOW_METADATA_MAX_ENTRIES = 5000;
const NOSTR_SHOW_LOOKUP_TIMEOUT_MS = 12_000;
const NOSTR_SHOW_FUTURE_SKEW_S = 300;
const NOSTR_SHOW_TITLE_MAX = 200;
const NOSTR_SHOW_DESCRIPTION_MAX = 2000;

type ShowMetadataEntry = { event: NostrEvent | null; checkedAt: number };
/** Show metadata per relay set and author. A null event means a complete lookup found none. */
const showMetadataCache = new Map<string, ShowMetadataEntry>();

function showMetadataKey(relayKey: string, pubkey: string): string {
  return `${relayKey}|${pubkey}`;
}

function readShowMetadataCache(key: string): ShowMetadataEntry | undefined {
  const entry = showMetadataCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.checkedAt > NOSTR_SHOW_METADATA_TTL_MS) {
    showMetadataCache.delete(key);
    return undefined;
  }
  return entry;
}

function rememberShowMetadata(key: string, event: NostrEvent | null): void {
  const previous = showMetadataCache.get(key)?.event;
  const next = event && previous && !isNewerReplaceableEvent(event, previous) ? previous : event;
  showMetadataCache.delete(key);
  showMetadataCache.set(key, { event: next, checkedAt: Date.now() });
  while (showMetadataCache.size > NOSTR_SHOW_METADATA_MAX_ENTRIES) {
    const oldest = showMetadataCache.keys().next().value;
    if (oldest === undefined) break;
    showMetadataCache.delete(oldest);
  }
}

/** Accept a pagination cursor only if it is a past timestamp that moves strictly backward. */
function safeNextUntil(candidate: number | undefined, pageParam: number | undefined, now: number): number | undefined {
  if (candidate === undefined || !Number.isSafeInteger(candidate) || candidate <= 0 || candidate > now) return undefined;
  if (pageParam !== undefined && candidate >= pageParam) return undefined;
  return candidate;
}

function clampText(value: string | undefined, max: number): string | undefined {
  return value ? value.slice(0, max) : undefined;
}

function podcastReadRelays(config: AppConfig): string[] {
  const excluded = new Set(config.excludedUserRelays.read.map(normalizeRelayAddress));
  const urls = config.relayMetadata.relays.filter(relay => relay.read && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url);
  // The shared catalog is a discovery source, independently of the pool's read router.
  if (!urls.some(url => normalizeRelayAddress(url) === normalizeRelayAddress(OSTRIFY_RELAY_URL))) urls.push(OSTRIFY_RELAY_URL);
  return [...new Map(urls.map(url => [normalizeRelayAddress(url), url])).values()].sort();
}

// Returns once relays have answered plus a short grace period, instead of waiting for the slowest relay.
// Relays still outstanding are reported in incompleteRelays; callers merge any cached results for them.
async function queryPodcastRelays(nostr: NPool, relays: string[], filters: NostrFilter[], signal: AbortSignal) {
  const result = await queryLibraryEvents(nostr, relays, filters, signal, { waitForAll: false });
  if (!result.events.length && !result.completedRelays.length) throw new Error('No podcast relay responded. Check your relay settings and try again.');
  return result;
}

// Each kind has its own relay limit. Advancing to the newest saturated kind's
// boundary avoids skipping a quieter kind when another has many older events.
function cachedPodcastPage<T>(client: ReturnType<typeof useQueryClient>, key: readonly unknown[], pageParam: number | undefined): T | undefined {
  const existing = client.getQueryData<InfiniteData<T, number | undefined>>(key);
  const index = existing?.pageParams.findIndex(param => param === pageParam) ?? -1;
  return index >= 0 ? existing?.pages[index] : undefined;
}

/** The cursor a page already had before this refetch, used when a refetch yields none. */
function previousNextUntil(client: ReturnType<typeof useQueryClient>, key: readonly unknown[], pageParam: number): number | undefined {
  const existing = client.getQueryData<InfiniteData<{ nextUntil?: number }, number | undefined>>(key);
  const index = existing?.pageParams.findIndex(param => param === pageParam) ?? -1;
  return index >= 0 ? existing?.pages[index]?.nextUntil : undefined;
}

function podcastNextUntil(eventsByRelay: Record<string, NostrEvent[]>, kinds: number[], limit = NOSTR_SHOW_PAGE_SIZE): number | undefined {
  const boundaries = Object.values(eventsByRelay).flatMap(events => kinds.flatMap(kind => {
    const matching = events.filter(event => event.kind === kind);
    return matching.length >= limit ? [Math.min(...matching.map(event => event.created_at)) - 1] : [];
  }));
  return boundaries.length ? Math.max(...boundaries) : undefined;
}
// Keep concurrency low so a burst of lookups doesn't trigger Fountain's rate limit.
const FOUNTAIN_SHOWS_PER_LOOKUP_BATCH = 2;
const FOUNTAIN_MAX_REFERENCE_BATCH = 16;
// Bound each page so a run of unresolved references returns partial progress and
// leaves the rest for the next page instead of timing out the whole query.
const FOUNTAIN_MAX_LOOKUP_ATTEMPTS_PER_PAGE = 24;
const FOUNTAIN_PAGE_BUDGET_MS = 25_000;
const FOUNTAIN_LOOKUP_TIMEOUT_MS = 10_000;
// A shared lookup keeps running after a page gives up so another page can reuse it
// and its result still lands in the cache.
const FOUNTAIN_LOOKUP_SHARED_TIMEOUT_MS = 45_000;
const FOUNTAIN_LOOKUP_RETRY_DELAYS_MS: readonly number[] = [3_000, 8_000];
const FOUNTAIN_LOOKUP_CACHE_TTL_MS = 30 * 60 * 1000;
const FOUNTAIN_LOOKUP_MISS_TTL_MS = 2 * 60 * 1000;
const FOUNTAIN_LOOKUP_CACHE_MAX_ENTRIES = 500;
const NOSTR_NOTE_KIND = 1;
export const NOSTR_PODCAST_SHOW_KIND = 10154;
const NOSTR_PODCAST_EPISODE_KIND = 54;
const FOUNTAIN_REFERENCE_SCAN_PAGE = 120;
const PODCAST_FAVORITES_KIND = 10054;
const PODCAST_LIBRARY_QUERY_KEY = "podcast-favorites";

export interface PodcastFavorite {
  id: string;
  source: "nostr" | "podcast-index" | "fountain";
  title: string;
  publisher?: string;
  image?: string;
  feedId?: number;
  feedUrl?: string;
  feedGuid?: string;
  episodeGuid?: string;
  pubkey?: string;
  identity?: string;
  episode?: boolean;
  episodeId?: number;
  /** Public playback metadata for episodes without a resolvable catalog reference. */
  audioUrl?: string;
  showId?: string;
  duration?: number;
  createdAt?: number;
  mimeType?: string;
}

/** Keep the existing Podcast Index identifier so older saved episodes match. */
export function podcastEpisodeFavorite(track: Track): PodcastFavorite {
  const indexIdMatch = /^podcast-index:episode:id:(\d{1,12})$/.exec(track.id);
  const candidateId = track.podcastIndexEpisodeId ?? (indexIdMatch ? Number(indexIdMatch[1]) : undefined);
  const episodeId = candidateId && Number.isInteger(candidateId) && candidateId > 0 ? candidateId : undefined;
  const feedMatch = /^podcast-index:(\d{1,12})$/.exec(track.showId ?? '');
  return {
    id: episodeId ? `podcast-index:episode:id:${episodeId}` : track.id,
    source: episodeId || track.source === 'podcast-index' ? 'podcast-index' : track.source === 'fountain' ? 'fountain' : 'nostr',
    title: track.title,
    publisher: track.artist,
    image: sanitizeUrl(track.image),
    episode: true,
    episodeId,
    feedId: feedMatch ? Number(feedMatch[1]) : undefined,
    feedGuid: cleanPodcastGuid(track.podcastGuid),
    episodeGuid: cleanPodcastGuid(track.episodeGuid),
    audioUrl: sanitizeUrl(track.url),
    showId: track.showId,
    pubkey: /^[0-9a-f]{64}$/i.test(track.pubkey) ? track.pubkey.toLowerCase() : undefined,
    duration: track.duration,
    createdAt: track.createdAt,
    mimeType: track.mimeType,
  };
}

/** Restore a playable snapshot when a source lookup is unavailable. */
export function podcastFavoriteTrack(favorite: PodcastFavorite): Track | undefined {
  const url = sanitizeUrl(favorite.audioUrl);
  if (!favorite.episode || !url) return undefined;
  return {
    id: favorite.id,
    source: favorite.source === 'nostr' ? undefined : favorite.source,
    podcastIndexEpisodeId: favorite.episodeId,
    showId: favorite.showId ?? (favorite.feedId ? `podcast-index:${favorite.feedId}` : undefined),
    podcastGuid: cleanPodcastGuid(favorite.feedGuid),
    episodeGuid: cleanPodcastGuid(favorite.episodeGuid),
    url,
    title: favorite.title,
    artist: favorite.publisher,
    image: sanitizeUrl(favorite.image),
    pubkey: favorite.pubkey ?? '',
    duration: favorite.duration,
    createdAt: favorite.createdAt ?? 0,
    mimeType: favorite.mimeType,
    kind: 'podcast',
    topics: ['podcast'],
  };
}

export function parsePodcastFavorites(event: NostrEvent | undefined): PodcastFavorite[] {
  if (!event) return [];
  const metadata = new Map<string, { title?: string; publisher?: string; image?: string; feedId?: number }>();
  for (const [name, id, title, publisher, image, feedId] of event.tags) {
    if (name !== "ostrify" || !id) continue;
    metadata.set(id, {
      title: text(title), publisher: text(publisher), image: sanitizeUrl(image),
      feedId: feedId && /^\d{1,12}$/.test(feedId) ? Number(feedId) : undefined,
    });
  }
  const favorites = new Map<string, PodcastFavorite>();
  const structuredShowIdentities = new Set(event.tags.flatMap(([name, id, , , , identity]) => name === "ostrify-show" && id && identity ? [identity] : []));
  for (const [name, value] of event.tags) {
    if (name === "p" && value && /^[0-9a-f]{64}$/i.test(value)) {
      const id = `nostr:${value}`;
      const data = metadata.get(id);
      favorites.set(id, { id, source: "nostr", title: data?.title ?? `Podcast by ${value.slice(0, 8)}`, publisher: data?.publisher, image: data?.image, pubkey: value });
    }
    if (name === "url" && value) {
      const safeUrl = sanitizeUrl(value);
      if (!safeUrl) continue;
      const parsedUrl = new URL(safeUrl);
      const legacyFeedId = parsedUrl.searchParams.get("ostrify_feed_id");
      const legacyTitle = parsedUrl.searchParams.get("ostrify_title");
      const legacyPublisher = parsedUrl.searchParams.get("ostrify_publisher");
      const legacyImage = sanitizeUrl(parsedUrl.searchParams.get("ostrify_image"));
      parsedUrl.searchParams.delete("ostrify_feed_id");
      parsedUrl.searchParams.delete("ostrify_title");
      parsedUrl.searchParams.delete("ostrify_publisher");
      parsedUrl.searchParams.delete("ostrify_image");
      const feedUrl = parsedUrl.toString();
      if (structuredShowIdentities.has(value) || structuredShowIdentities.has(feedUrl)) continue;
      const data = metadata.get(value) ?? metadata.get(feedUrl);
      const feedId = data?.feedId ?? (legacyFeedId && /^\d{1,12}$/.test(legacyFeedId) ? Number(legacyFeedId) : undefined);
      const id = feedId ? `podcast-index:${feedId}` : `feed:${feedUrl}`;
      favorites.set(id, { id, source: "podcast-index", feedId, feedUrl, title: data?.title ?? legacyTitle ?? feedUrl, publisher: data?.publisher ?? legacyPublisher ?? undefined, image: data?.image ?? legacyImage });
    }
  }
  for (const [name, id, title, publisher, image, feedId, episodeId, source, audioUrl, showId, pubkey, duration, createdAt, mimeType, feedGuid, episodeGuid] of event.tags) {
    if (name !== "ostrify-episode" || !id || id.length > 4096) continue;
    const parsedEpisodeId = episodeId && /^\d{1,12}$/.test(episodeId) && Number(episodeId) > 0 ? Number(episodeId) : undefined;
    const parsedSource = source === 'nostr' || source === 'fountain' || source === 'podcast-index' ? source : parsedEpisodeId ? 'podcast-index' : undefined;
    if (!parsedSource) continue;
    const parsedDuration = Number(duration);
    const parsedCreatedAt = Number(createdAt);
    favorites.set(id, { id, source: parsedSource, title: text(title) ?? (parsedEpisodeId ? `Episode ${parsedEpisodeId}` : 'Podcast episode'), publisher: text(publisher), image: sanitizeUrl(image), feedId: feedId && /^\d{1,12}$/.test(feedId) ? Number(feedId) : undefined, feedGuid: cleanPodcastGuid(text(feedGuid)), episodeGuid: cleanPodcastGuid(text(episodeGuid)), episode: true, episodeId: parsedEpisodeId, audioUrl: sanitizeUrl(audioUrl), showId: text(showId), pubkey: pubkey && /^[0-9a-f]{64}$/i.test(pubkey) ? pubkey.toLowerCase() : undefined, duration: duration && Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : undefined, createdAt: createdAt && Number.isFinite(parsedCreatedAt) && parsedCreatedAt > 0 ? parsedCreatedAt : undefined, mimeType: text(mimeType) });
  }
  for (const [name, id, title, publisher, image, identity, feedId] of event.tags) {
    if (name !== "ostrify-show" || !id) continue;
    const parsedFeedId = feedId && /^\d{1,12}$/.test(feedId) ? Number(feedId) : undefined;
    const safeIdentity = text(identity) ?? "";
    favorites.set(id, {
      id,
      source: safeIdentity.startsWith("nostr:") ? "nostr" : safeIdentity.startsWith("fountain:") ? "fountain" : "podcast-index",
      title: text(title) ?? "Podcast",
      publisher: text(publisher),
      image: sanitizeUrl(image),
      feedUrl: safeIdentity.startsWith("https://") ? safeIdentity : undefined,
      feedGuid: safeIdentity.startsWith("fountain:") ? safeIdentity.slice("fountain:".length) : undefined,
      feedId: parsedFeedId,
      pubkey: safeIdentity.startsWith("nostr:") ? safeIdentity.slice(6) : undefined,
      identity: safeIdentity,
    });
  }
  return [...favorites.values()];
}

interface FountainEpisodeHit {
  _id?: unknown;
  _type?: unknown;
  _guid?: unknown;
  info?: unknown;
}

interface FountainEpisodeInfo {
  title?: unknown;
  subtitle?: unknown;
  publisher?: unknown;
  image?: unknown;
  audio?: unknown;
  duration?: unknown;
  published?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Cached tracks may predate `topics` or hold malformed values; always return a string array. */
function cachedTopics(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((topic): topic is string => typeof topic === "string").slice(0, 12) : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function createFountainTrack(
  id: string,
  info: FountainEpisodeInfo,
  url: string,
  title: string,
  duration: number | undefined,
  publishedAt: number,
  showId?: string,
): Track {
  return {
    id: `fountain:${id}`,
    source: "fountain",
    url,
    title,
    artist: text(info.subtitle) ?? text(info.publisher),
    image: sanitizeUrl(text(info.image)),
    pubkey: "",
    duration,
    kind: "podcast",
    topics: ["podcast", "fountain"],
    createdAt: Number.isFinite(publishedAt) ? Math.floor(publishedAt / 1000) : 0,
    ...(showId ? { showId } : {}),
  };
}

export function fountainTrackUrl(trackId: string): string | undefined {
  const match = /^fountain:(episode:id:\S{20})$/.exec(trackId);
  return match ? `https://fountain.fm/episode/${encodeURIComponent(match[1].slice("episode:id:".length))}` : undefined;
}

export function fountainTrackId(url: string): string | undefined {
  const match = /^https:\/\/fountain\.fm\/(?:episode|track)\/([^/?#]+)$/.exec(url);
  if (!match) return undefined;
  try {
    const id = decodeURIComponent(match[1]);
    return /^.{20}$/.test(id) ? `fountain:episode:id:${id}` : undefined;
  } catch {
    return undefined;
  }
}

/** Fetch one Fountain episode by its stable Fountain content ID. */
export async function fetchFountainTrack(trackId: string, signal: AbortSignal): Promise<Track | null> {
  if (!fountainTrackUrl(trackId)) return null;
  const fountainId = trackId.slice("fountain:".length);
  if (!/^episode:id:\S{20}$/.test(fountainId)) return null;
  const response = await fetch(`${FOUNTAIN_API}/content/${encodeURIComponent(fountainId)}`, { signal });
  if (!response.ok) throw new Error(`Fountain returned ${response.status}`);
  const data: unknown = await response.json();
  if (!isRecord(data) || !isRecord(data.hit) || data.hit._type !== "EPISODE" || !isRecord(data.hit.info)) return null;
  const info = data.hit.info;
  const url = sanitizeUrl(text(info.audio));
  const title = text(info.title);
  if (!url || !title) return null;
  const published = text(info.published);
  const timestamp = published ? Date.parse(published) : NaN;
  const duration = typeof info.duration === "number" && Number.isFinite(info.duration) && info.duration > 0
    ? info.duration
    : undefined;
  return createFountainTrack(fountainId, info, url, title, duration, timestamp);
}

/** Return the first playable podcast episode Fountain can resolve for a NIP-73 GUID. */
async function lookupFountainEpisodeUncached(
  itemGuid: string,
  feedGuid: string | undefined,
  signal: AbortSignal,
): Promise<Track | null> {
  if (!EPISODE_GUID_RE.test(itemGuid) || (feedGuid && !EPISODE_GUID_RE.test(feedGuid))) return null;

  const data = await withFountainLookupRetries(async attemptSignal => {
    const result = await fetch(`${FOUNTAIN_API}/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: `podcast:item:guid:${itemGuid}`,
        ...(feedGuid ? { parent: `podcast:guid:${feedGuid}` } : {}),
      }),
      signal: attemptSignal,
    });
    if (result.status === 404) return null;
    if (!result.ok) throw new FountainLookupError(`Fountain returned ${result.status}`, result.status, retryAfterMs(result));
    return await result.json() as unknown;
  }, signal);
  if (!isRecord(data) || !Array.isArray(data.hits)) return null;
  const hit = data.hits.find((candidate): candidate is FountainEpisodeHit => {
    if (!isRecord(candidate) || candidate._type !== "EPISODE" || !isRecord(candidate.info)) return false;
    return !!sanitizeUrl(text(candidate.info.audio));
  });
  if (!hit || !isRecord(hit.info)) return null;

  const info = hit.info as FountainEpisodeInfo;
  const url = sanitizeUrl(text(info.audio));
  const title = text(info.title);
  if (!url || !title) return null;

  const published = text(info.published);
  const publishedAt = published ? Date.parse(published) : NaN;
  const duration = typeof info.duration === "number" && Number.isFinite(info.duration) && info.duration > 0
    ? info.duration
    : undefined;

  const contentId = text(hit._id);
  if (!contentId || !/^\S{20}$/.test(contentId)) return null;
  return createFountainTrack(`episode:id:${contentId}`, info, url, title, duration, publishedAt);
}

async function lookupFountainEpisode(itemGuid: string, feedGuid: string | undefined, signal: AbortSignal): Promise<Track | null> {
  return withFountainLookupCache(`${FOUNTAIN_API}:episode:${itemGuid}:${feedGuid ?? ""}`, signal, lookupSignal => lookupFountainEpisodeUncached(itemGuid, feedGuid, lookupSignal));
}

/**
 * Fetch podcast episodes. Combines true NIP-F4 episodes (kind 54), audio
 * tracks/notes tagged as podcasts, and Fountain episode GUID references.
 */
interface FountainEpisodeLookupFailure {
  itemGuid: string;
  feedGuid?: string;
  failure: FountainLookupFailure;
}

interface FountainEpisodeProgress {
  tracks: Track[];
  failures: FountainEpisodeLookupFailure[];
  isResolving: boolean;
}

interface FountainShowProgress {
  shows: PodcastShow[];
  failures: FountainShowLookupFailure[];
  isResolving: boolean;
}

/** What a lookup shows before any progress is saved. Shared, so treat it as read-only. */
const EMPTY_EPISODE_PROGRESS: FountainEpisodeProgress = { tracks: [], failures: [], isResolving: false };
const EMPTY_SHOW_PROGRESS: FountainShowProgress = { shows: [], failures: [], isResolving: false };

function normalizeFountainFailure(value: unknown): FountainLookupFailure {
  if (!isRecord(value) || typeof value.category !== "string") return { category: "unknown" };
  const categories: FountainFailureCategory[] = ["timeout", "network", "rate-limit", "server", "http", "response", "unknown"];
  const category = categories.find(candidate => candidate === value.category) ?? "unknown";
  return { category, ...(typeof value.status === "number" ? { status: value.status } : {}) };
}

function normalizeFountainEpisodeLookupFailure(value: unknown): FountainEpisodeLookupFailure | null {
  if (!isRecord(value) || typeof value.itemGuid !== "string") return null;
  return {
    itemGuid: value.itemGuid,
    ...(typeof value.feedGuid === "string" ? { feedGuid: value.feedGuid } : {}),
    failure: normalizeFountainFailure(value.failure),
  };
}

interface FountainShowLookupFailure {
  guid: string;
  failure: FountainLookupFailure;
}

function normalizeFountainShowLookupFailure(value: unknown): FountainShowLookupFailure | null {
  if (typeof value === "string") return { guid: value, failure: { category: "unknown" } };
  if (!isRecord(value) || typeof value.guid !== "string") return null;
  const category = isRecord(value.failure) && typeof value.failure.category === "string" && ["timeout", "network", "rate-limit", "server", "http", "response", "unknown"].includes(value.failure.category)
    ? value.failure.category as FountainFailureCategory
    : "unknown";
  const status = isRecord(value.failure) && typeof value.failure.status === "number" ? value.failure.status : undefined;
  const failure: FountainLookupFailure = { category, ...(status !== undefined ? { status } : {}) };
  return { guid: value.guid, failure };
}

export function usePodcastEpisodes(limit = 80, fountainLimit = 10, enabled = true, sessionScope?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const [isRetryingLookups, setIsRetryingLookups] = useState(false);
  const sessionUserScope = sessionScope ? `${sessionScope}:${user?.pubkey ?? 'public'}` : undefined;
  const relayKey = podcastReadRelays(config).join('|');
  const queryKey = homeSessionQueryKey(sessionUserScope, ["podcast-episodes", limit, fountainLimit, FOUNTAIN_API, relayKey]);
  const progressKey = homeSessionQueryKey(sessionUserScope, ["podcast-episode-fountain-progress", limit, fountainLimit, FOUNTAIN_API, relayKey]);
  // Shows the progress another query saves; `skipToken` marks it as a query that never fetches itself.
  const progressQuery = useQuery<FountainEpisodeProgress>({ queryKey: progressKey, queryFn: skipToken, initialData: EMPTY_EPISODE_PROGRESS });
  const progress = progressQuery.data ?? EMPTY_EPISODE_PROGRESS;
  const progressTracks = (Array.isArray(progress.tracks) ? progress.tracks : []).filter((track): track is Track => !!track && typeof track === "object" && "url" in track);
  const fountainFailures = (Array.isArray(progress.failures) ? progress.failures : []).map(normalizeFountainEpisodeLookupFailure).filter((item): item is FountainEpisodeLookupFailure => !!item);

  const homeCacheKey = `${limit}:${fountainLimit}:${relayKey}`;
  const query = useQuery<Track[]>({
    queryKey,
    enabled,
    placeholderData: (previousData) => previousData,
    // Repeat visits start from the last saved list, then refresh in the background.
    initialData: () => readHomeEpisodeCache(homeCacheKey)?.tracks,
    initialDataUpdatedAt: () => readHomeEpisodeCache(homeCacheKey)?.savedAt,
    retry: 1,
    staleTime: sessionScope ? Infinity : 5 * 60 * 1000,
    refetchOnMount: sessionScope ? false : true,
    refetchOnWindowFocus: sessionScope ? false : undefined,
    queryFn: async (c) => {
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(30000)]);
      const filters = [
        { kinds: [54], limit },
        { kinds: [1063, 1], "#t": PODCAST_TOPICS, limit },
        // `k` is the NIP-73 kind label for the `i` reference; the GUID itself
        // lives in an unindexed tag value and must be resolved via Fountain.
        { kinds: [1], "#k": ["podcast:item:guid"], limit: Math.min(limit, Math.max(30, fountainLimit)) },
      ];
      const discovery = await queryPodcastRelays(nostr, relayKey.split('|').filter(Boolean), filters, signal);
      const discoveredEvents = discovery.events;
      captureDiscoveredAudioEvents(nostr, discoveredEvents, user?.pubkey);
      const tracks: Track[] = [];
      const seen = new Set<string>();
      for (const event of discoveredEvents) {
        const isFountainReference = event.tags.some(([name, value]) => name === "i" && (value?.startsWith("podcast:guid:") || value?.startsWith("podcast:item:guid:")));
        const track = isFountainReference && (event.kind === NOSTR_NOTE_KIND || event.kind === 1063) ? null : event.kind === 54 ? parsePodcastEpisodeTrack(event) : eventToTrack(event);
        if (!track || seen.has(track.url)) continue;
        seen.add(track.url);
        tracks.push({ ...track, kind: "podcast" });
      }
      // A partial answer (silent relays) only adds to the previous list, so a slow load can't shrink it.
      // A complete answer is taken as-is.
      const previousTracks = queryClient.getQueryData<Track[]>(queryKey) ?? [];
      const partial = discovery.incompleteRelays.length > 0 && previousTracks.length > 0;
      if (partial) {
        const merged = new Map(previousTracks.map(track => [track.url, track]));
        for (const track of tracks) merged.set(track.url, track);
        tracks.splice(0, tracks.length, ...merged.values());
      }

      const fountainReferences = new Map<string, string | undefined>();
      const relatedEvents = new Map<string, NostrEvent>();
      for (const event of discoveredEvents) {
        if (event.kind !== NOSTR_NOTE_KIND) continue;
        const itemReference = event.tags.find(([name, value]) => name === "i" && value?.startsWith("podcast:item:guid:"))?.[1];
        const itemGuid = itemReference?.slice("podcast:item:guid:".length);
        if (!itemGuid || !EPISODE_GUID_RE.test(itemGuid)) continue;
        relatedEvents.set(itemGuid, event);
        if (fountainReferences.has(itemGuid)) continue;
        const feedReference = event.tags.find(([name, value]) => name === "i" && value?.startsWith("podcast:guid:"))?.[1];
        const feedGuid = feedReference?.slice("podcast:guid:".length);
        fountainReferences.set(itemGuid, feedGuid && EPISODE_GUID_RE.test(feedGuid) ? feedGuid : undefined);
      }

      const lookupFailures: FountainEpisodeLookupFailure[] = [];
      const provisionalTracks = new Map(tracks.map(track => [track.url, track]));
      const referencesToResolve = [...fountainReferences.entries()].slice(0, fountainLimit);
      const referenceBatches = Array.from(
        { length: Math.ceil(referencesToResolve.length / FOUNTAIN_SHOWS_PER_LOOKUP_BATCH) },
        (_, index) => referencesToResolve.slice(index * FOUNTAIN_SHOWS_PER_LOOKUP_BATCH, (index + 1) * FOUNTAIN_SHOWS_PER_LOOKUP_BATCH),
      );
      queryClient.setQueryData<FountainEpisodeProgress>(progressKey, { tracks: [...tracks], failures: [], isResolving: true });
      for (const batch of referenceBatches) {
        if (signal.aborted) {
          queryClient.setQueryData<FountainEpisodeProgress>(progressKey, current => ({ tracks: current?.tracks ?? [], failures: current?.failures ?? [], isResolving: false }));
          throw signal.reason;
        }
        await Promise.all(batch.map(async ([itemGuid, feedGuid]) => {
          try {
            const track = await lookupFountainEpisode(itemGuid, feedGuid, signal);
            if (track && !provisionalTracks.has(track.url)) {
              const reference = relatedEvents.get(itemGuid);
              const feedReference = reference?.tags.find(([name, value]) => name === "i" && value?.startsWith("podcast:guid:"))?.[1];
              const relatedFeedGuid = feedReference?.slice("podcast:guid:".length);
              provisionalTracks.set(track.url, relatedFeedGuid ? { ...track, showId: `fountain:show:id:${relatedFeedGuid}` } : track);
            }
          } catch (error) {
            if (signal.aborted) {
              queryClient.setQueryData<FountainEpisodeProgress>(progressKey, current => ({ tracks: current?.tracks ?? [], failures: current?.failures ?? [], isResolving: false }));
              return;
            }
            lookupFailures.push({ itemGuid, feedGuid, failure: describeFountainFailure(error) });
          }
          queryClient.setQueryData<FountainEpisodeProgress>(progressKey, {
            tracks: [...provisionalTracks.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit),
            failures: [...lookupFailures],
            isResolving: true,
          });
        }));
      }
      queryClient.setQueryData<FountainEpisodeProgress>(progressKey, {
        tracks: [...provisionalTracks.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit),
        failures: lookupFailures,
        isResolving: false,
      });
      const finalTracks = [...provisionalTracks.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit);
      // Save only when the list has content, and only as a complete replacement or a partial merge (see above).
      if (finalTracks.length > 0 && !sessionScope) {
        const saved = readHomeEpisodeCache(homeCacheKey);
        const toSave = partial && saved
          ? [...new Map([...saved.tracks, ...finalTracks].map(track => [track.url, track])).values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit)
          : finalTracks;
        writeHomeEpisodeCache(homeCacheKey, { savedAt: Date.now(), tracks: toSave });
      }
      return finalTracks;
    },
  });
  const retryFountainLookups = async () => {
    const failures = queryClient.getQueryData<FountainEpisodeProgress>(progressKey)?.failures ?? [];
    if (!failures.length || isRetryingLookups) return;
    setIsRetryingLookups(true);
    try {
      const signal = AbortSignal.timeout(30000);
      const results = await Promise.allSettled(failures.map(failure => lookupFountainEpisode(failure.itemGuid, failure.feedGuid, signal)));
      const remainingFailures: FountainEpisodeLookupFailure[] = [];
      const recoveredTracks: Track[] = [];
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          if (result.value) {
            const failure = failures[index];
            recoveredTracks.push(failure.feedGuid ? { ...result.value, showId: `fountain:show:id:${failure.feedGuid}` } : result.value);
          }
        } else {
          remainingFailures.push({ ...failures[index], failure: describeFountainFailure(result.reason) });
        }
      });
      if (recoveredTracks.length) {
        queryClient.setQueryData<Track[]>(queryKey, current => {
          const merged = new Map((current ?? []).map(track => [track.url, track]));
          for (const track of recoveredTracks) merged.set(track.url, track);
          return [...merged.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit);
        });
      }
      queryClient.setQueryData<FountainEpisodeProgress>(progressKey, current => ({ tracks: current?.tracks ?? [], failures: remainingFailures, isResolving: false }));
    } finally {
      setIsRetryingLookups(false);
    }
  };
  const fountainLookupFailureSummary = summarizeFountainFailures(fountainFailures.map(item => item.failure));
  const isResolvingFountainReferences = progress.isResolving && progressTracks.some(track => track.source === "fountain");
  const mergedTracks = new Map<string, Track>();
  for (const track of query.data ?? []) mergedTracks.set(track.url, track);
  for (const track of progressTracks) mergedTracks.set(track.url, track);
  const data = [...mergedTracks.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit);
  return { ...query, data, isResolvingFountainReferences, fountainLookupFailures: fountainFailures, fountainLookupFailureSummary, retryFountainLookups, isRetryingFountainLookups: isRetryingLookups };
}

function fountainShowFromHit(hit: Record<string, unknown>, feedGuid?: string): PodcastShow | null {
  if (hit._type !== "SHOW" || typeof hit._id !== "string" || !isRecord(hit.info)) return null;
  const title = text(hit.info.title);
  if (!title) return null;
  const rawId = hit._id;
  if (rawId.length !== 20) return null;
  return {
    id: `fountain:show:id:${rawId}`,
    title,
    image: sanitizeUrl(text(hit.info.image)),
    description: text(hit.info.description),
    publisher: text(hit.info.publisher),
    feedUrl: sanitizeUrl(text(hit.info.rss)),
    website: sanitizeUrl(text(hit.info.website)),
    source: "fountain",
    feedGuid: text(hit._guid) ?? feedGuid,
  };
}

/** Load show metadata by its author's pubkey, independent of discovery pages. */
export function useNostrPodcastShow(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const excluded = new Set(config.excludedUserRelays.read.map(url => url.trim().replace(/\/+$/, '').toLowerCase()));
  const relayKey = config.relayMetadata.relays.filter(relay => relay.read && !excluded.has(relay.url.trim().replace(/\/+$/, '').toLowerCase())).map(relay => relay.url).sort().join('|');
  return useQuery({
    queryKey: ['nostr-podcast-show', pubkey ?? '', relayKey],
    enabled: !!pubkey && /^[0-9a-f]{64}$/i.test(pubkey),
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }): Promise<PodcastShow | null> => {
      if (!pubkey || !/^[0-9a-f]{64}$/i.test(pubkey)) return null;
      const relays = [...new Set([...relayKey.split('|').filter(Boolean), OSTRIFY_RELAY_URL])];
      const filters: NostrFilter[] = [{ kinds: [NOSTR_PODCAST_SHOW_KIND], authors: [pubkey], limit: 10 }];
      // The show may be published to the podcaster's own write relays; look those up in parallel.
      const [result, outbox] = await Promise.all([
        queryLibraryEvents(nostr, relays, filters, signal, { waitForAll: true }),
        outboxEventsForProfile(nostr, relays, pubkey, filters, signal),
      ]);
      if (!result.completedRelays.length && !result.events.length) throw new Error('No relay finished checking show details.');
      const event = newestEventForCoordinate([...result.events, ...outbox.events], pubkey, NOSTR_PODCAST_SHOW_KIND);
      if (!event) return null;
      return { id: `nostr:${pubkey}`, pubkey, title: text(event.tags.find(([name]) => name === 'title')?.[1]) ?? 'Podcast', image: sanitizeUrl(event.tags.find(([name]) => name === 'image')?.[1]), description: text(event.tags.find(([name]) => name === 'description')?.[1]), source: 'nostr', event };
    },
  });
}

/** Load recent Nostr podcast episodes from enabled relays for one show account. */
export function useNostrPodcastEpisodesForShow(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const excluded = new Set(config.excludedUserRelays.read.map(url => url.trim().replace(/\/+$/, '').toLowerCase()));
  const relayKey = config.relayMetadata.relays.filter(relay => relay.read && !excluded.has(relay.url.trim().replace(/\/+$/, '').toLowerCase())).map(relay => relay.url).sort().join('|');
  const queryClient = useQueryClient();
  const showKey = ["podcast-show-episodes", pubkey ?? "", relayKey] as const;
  return useQuery({
    queryKey: showKey,
    enabled: !!pubkey && /^[0-9a-f]{64}$/i.test(pubkey),
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }): Promise<Track[]> => {
      if (!pubkey || !/^[0-9a-f]{64}$/i.test(pubkey)) return [];
      const filters = [
        { kinds: [NOSTR_PODCAST_EPISODE_KIND], authors: [pubkey], limit: 100 },
        { kinds: [1063, NOSTR_NOTE_KIND], authors: [pubkey], "#t": PODCAST_TOPICS, limit: 100 },
      ];
      const querySignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
      const relays = [...new Set([...relayKey.split('|').filter(Boolean), OSTRIFY_RELAY_URL])];
      // Episodes may be published to the podcaster's own write relays; look those up in parallel.
      // Return once relays have answered plus the grace period, rather than waiting for the slowest relay.
      const [result, outbox] = await Promise.all([
        queryLibraryEvents(nostr, relays, filters, querySignal, { waitForAll: false }),
        outboxEventsForProfile(nostr, relays, pubkey, filters, querySignal),
      ]);
      if (!result.completedRelays.length && !result.events.length) throw new Error('No relay finished checking this show.');
      const discoveredEvents = [...result.events, ...outbox.events].filter(event => event.pubkey === pubkey);
      captureDiscoveredAudioEvents(nostr, discoveredEvents, user?.pubkey);
      const seen = new Set<string>();
      const fresh = discoveredEvents.sort((a, b) => b.created_at - a.created_at).flatMap(event => {
        const hasPodcastTopic = event.tags.some(([name, value]) => name === "t" && value && PODCAST_TOPICS.includes(value.toLowerCase()));
        if (event.kind !== NOSTR_PODCAST_EPISODE_KIND && !hasPodcastTopic) return [];
        const track = event.kind === NOSTR_PODCAST_EPISODE_KIND ? parsePodcastEpisodeTrack(event) : eventToTrack(event);
        if (!track || seen.has(track.url)) return [];
        seen.add(track.url);
        return [{ ...track, showId: `nostr:${pubkey}`, kind: "podcast" as const }];
      }).sort((left, right) => right.createdAt - left.createdAt);
      // A partial answer (silent relays) only adds to what this show already listed, so it can't shrink the list.
      const previous = queryClient.getQueryData<Track[]>(showKey) ?? [];
      if (result.incompleteRelays.length === 0 || previous.length === 0) return fresh;
      const merged = new Map(previous.map(track => [track.url, track]));
      for (const track of fresh) merged.set(track.url, track);
      return [...merged.values()].sort((left, right) => right.createdAt - left.createdAt);
    },
  });
}

// Last good first page of Nostr episodes, per relay set, so repeat visits render immediately.
// Stored as plain track fields only; every value is re-validated when read.
const EPISODE_CACHE_PREFIX = "ostrify-podcast-episodes-v1:";

interface CachedEpisodePage {
  savedAt: number;
  tracks: Track[];
  nextUntil?: number;
}

function episodeCacheKey(relayKey: string): string {
  return `${EPISODE_CACHE_PREFIX}${relayKey}`;
}

function readEpisodeCache(relayKey: string): CachedEpisodePage | undefined {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(episodeCacheKey(relayKey)) ?? "null");
    if (!isRecord(raw) || typeof raw.savedAt !== "number" || !Array.isArray(raw.tracks)) return undefined;
    if (Date.now() - raw.savedAt > SHOW_CACHE_MAX_AGE_MS || raw.savedAt > Date.now() + NOSTR_SHOW_FUTURE_SKEW_S * 1000) return undefined;
    const tracks: Track[] = [];
    const seen = new Set<string>();
    for (const value of raw.tracks.slice(0, NOSTR_SHOW_PAGE_SIZE * 3)) {
      if (!isRecord(value) || typeof value.url !== "string" || typeof value.title !== "string" || typeof value.createdAt !== "number") continue;
      const url = sanitizeUrl(value.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      tracks.push({
        ...(value as unknown as Track),
        url,
        title: clampText(text(value.title), NOSTR_SHOW_TITLE_MAX) ?? "Episode",
        image: sanitizeUrl(typeof value.image === "string" ? value.image : undefined),
        kind: "podcast",
        topics: cachedTopics(value.topics),
      });
    }
    const nextUntil = typeof raw.nextUntil === "number" && Number.isSafeInteger(raw.nextUntil) ? raw.nextUntil : undefined;
    return { savedAt: raw.savedAt, tracks, nextUntil };
  } catch {
    return undefined;
  }
}

function writeEpisodeCache(relayKey: string, page: CachedEpisodePage): void {
  try {
    localStorage.setItem(episodeCacheKey(relayKey), JSON.stringify({
      savedAt: page.savedAt,
      tracks: page.tracks.slice(0, NOSTR_SHOW_PAGE_SIZE * 3).map(track => ({
        url: track.url, title: track.title, image: track.image, createdAt: track.createdAt, duration: track.duration,
        pubkey: track.pubkey, artist: track.artist, id: track.id, source: track.source, kind: track.kind, topics: track.topics,
      })),
      nextUntil: page.nextUntil,
    }));
  } catch {
    // Storage may be full or disabled; the cache is an optimization only.
  }
}

// Last good home-page episode list, per relay set and list size. Uses the same validation as the episode feed.
const HOME_CACHE_PREFIX = "ostrify-home-episodes-v1:";

function readHomeEpisodeCache(key: string): { savedAt: number; tracks: Track[] } | undefined {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(`${HOME_CACHE_PREFIX}${key}`) ?? "null");
    if (!isRecord(raw) || typeof raw.savedAt !== "number" || !Array.isArray(raw.tracks)) return undefined;
    if (Date.now() - raw.savedAt > SHOW_CACHE_MAX_AGE_MS || raw.savedAt > Date.now() + NOSTR_SHOW_FUTURE_SKEW_S * 1000) return undefined;
    const tracks: Track[] = [];
    const seen = new Set<string>();
    for (const value of raw.tracks.slice(0, 200)) {
      if (!isRecord(value) || typeof value.url !== "string" || typeof value.title !== "string" || typeof value.createdAt !== "number") continue;
      const url = sanitizeUrl(value.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      tracks.push({
        ...(value as unknown as Track),
        url,
        title: clampText(text(value.title), NOSTR_SHOW_TITLE_MAX) ?? "Episode",
        image: sanitizeUrl(typeof value.image === "string" ? value.image : undefined),
        kind: "podcast",
        topics: cachedTopics(value.topics),
      });
    }
    return tracks.length ? { savedAt: raw.savedAt, tracks } : undefined;
  } catch {
    return undefined;
  }
}

function writeHomeEpisodeCache(key: string, page: { savedAt: number; tracks: Track[] }): void {
  try {
    localStorage.setItem(`${HOME_CACHE_PREFIX}${key}`, JSON.stringify({
      savedAt: page.savedAt,
      tracks: page.tracks.slice(0, 200).map(track => ({
        url: track.url, title: track.title, image: track.image, createdAt: track.createdAt, duration: track.duration,
        pubkey: track.pubkey, artist: track.artist, id: track.id, source: track.source, kind: track.kind, showId: track.showId, topics: track.topics,
      })),
    }));
  } catch {
    // Storage may be full or disabled; the cache is an optimization only.
  }
}

export function useNostrPodcastEpisodeFeed(enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const relayKey = podcastReadRelays(config).join('|');
  const queryClient = useQueryClient();
  const queryKey = ["podcast-episodes", "nostr-feed", relayKey] as const;
  return useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: undefined as number | undefined,
    retry: 1,
    staleTime: 5 * 60 * 1000,
    // Seed the first page from the last good copy; it refetches in the background once older than staleTime.
    initialData: () => {
      const cached = readEpisodeCache(relayKey);
      if (!cached) return undefined;
      return {
        pages: [{ tracks: cached.tracks, nextUntil: cached.nextUntil, hasMore: cached.nextUntil !== undefined, incompleteRelays: 0 }],
        pageParams: [undefined],
      };
    },
    initialDataUpdatedAt: () => readEpisodeCache(relayKey)?.savedAt,
    queryFn: async ({ pageParam, signal: querySignal }) => {
      const signal = AbortSignal.any([querySignal, AbortSignal.timeout(NOSTR_SHOW_LOOKUP_TIMEOUT_MS)]);
      const until = pageParam;
      const now = Math.floor(Date.now() / 1000);
      const filters = [
        { kinds: [NOSTR_PODCAST_EPISODE_KIND], limit: NOSTR_SHOW_PAGE_SIZE, ...(until ? { until } : {}) },
        { kinds: [1063], "#t": PODCAST_TOPICS, limit: NOSTR_SHOW_PAGE_SIZE, ...(until ? { until } : {}) },
        { kinds: [NOSTR_NOTE_KIND], "#t": PODCAST_TOPICS, limit: NOSTR_SHOW_PAGE_SIZE, ...(until ? { until } : {}) },
      ];
      const result = await queryPodcastRelays(nostr, relayKey.split('|').filter(Boolean), filters, signal);
      const podcastEvents = result.events;
      captureDiscoveredAudioEvents(nostr, podcastEvents, user?.pubkey);
      const tracks: Track[] = [];
      const seen = new Set<string>();
      for (const event of podcastEvents) {
        // Ignore untrusted far-future timestamps, which would otherwise skew the cursor and sorting.
        if (event.created_at > now + NOSTR_SHOW_FUTURE_SKEW_S) continue;
        const referencesFountain = event.tags.some(([name, value]) => name === "i" && (value?.startsWith("podcast:guid:") || value?.startsWith("podcast:item:guid:")));
        if (referencesFountain && event.kind !== NOSTR_PODCAST_EPISODE_KIND) continue;
        const track = event.kind === NOSTR_PODCAST_EPISODE_KIND ? parsePodcastEpisodeTrack(event) : eventToTrack(event);
        if (!track || seen.has(track.url)) continue;
        seen.add(track.url);
        tracks.push({ ...track, kind: "podcast" });
      }
      // Always merge with what this page already showed, so a refetch can add or update tracks but never shrink a page.
      const cached = cachedPodcastPage<{ tracks: Track[]; nextUntil?: number }>(queryClient, queryKey, pageParam);
      const merged = new Map((cached?.tracks ?? []).map(track => [track.url, track]));
      for (const track of tracks) merged.set(track.url, track);
      const nextBoundary = podcastNextUntil(result.eventsByRelay, [NOSTR_PODCAST_EPISODE_KIND, 1063, NOSTR_NOTE_KIND]);
      const mergedUntil = cached?.nextUntil === undefined ? nextBoundary : nextBoundary === undefined ? cached.nextUntil : Math.max(cached.nextUntil, nextBoundary);
      // Keep this page's previous cursor if a refetch yields none, and accept only cursors that move strictly backward.
      const previousUntil = until !== undefined ? previousNextUntil(queryClient, queryKey, until) : undefined;
      const nextUntil = safeNextUntil(mergedUntil, until, now) ?? safeNextUntil(previousUntil, until, now);
      const sorted = [...merged.values()].sort((left, right) => right.createdAt - left.createdAt);
      // Save the first page. A complete answer replaces the saved copy; a partial one only adds to it.
      if (until === undefined && sorted.length > 0) {
        const saved = readEpisodeCache(relayKey);
        const toSave = result.incompleteRelays.length && saved
          ? [...new Map([...saved.tracks, ...sorted].map(track => [track.url, track])).values()].sort((left, right) => right.createdAt - left.createdAt)
          : sorted;
        writeEpisodeCache(relayKey, { savedAt: Date.now(), tracks: toSave, nextUntil });
      }
      return { tracks: sorted, nextUntil, hasMore: nextUntil !== undefined, incompleteRelays: result.incompleteRelays.length };
    },
    getNextPageParam: page => page.nextUntil,
    select: data => data,
  });
}

/** Fetch podcast show metadata (NIP-F4 kind:10154) for set of pubkeys. */
/**
 * Show metadata (kind 10154) is resolved in its own query, so the show list can render from
 * episode data immediately and titles, images, and descriptions fill in as lookups finish.
 */
function useNostrShowMetadata(relayKey: string, pubkeys: string[], enabled: boolean) {
  const { nostr } = useNostr();
  const pubkeyKey = pubkeys.join(",");
  return useQuery({
    queryKey: ["podcast-show-metadata", relayKey, pubkeyKey],
    enabled: enabled && pubkeys.length > 0,
    staleTime: NOSTR_SHOW_METADATA_TTL_MS,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal: querySignal }): Promise<Map<string, NostrEvent>> => {
      const now = Math.floor(Date.now() / 1000);
      const relayList = relayKey.split('|').filter(Boolean);
      const found = new Map<string, NostrEvent>();
      const misses: string[] = [];
      for (const pubkey of pubkeys) {
        const cached = readShowMetadataCache(showMetadataKey(relayKey, pubkey));
        if (!cached) misses.push(pubkey);
        else if (cached.event) found.set(pubkey, cached.event);
      }
      if (!misses.length) return found;

      // Batches run concurrently so the whole lookup costs one relay round trip.
      const batches: string[][] = [];
      for (let index = 0; index < misses.length; index += NOSTR_SHOW_METADATA_BATCH) {
        batches.push(misses.slice(index, index + NOSTR_SHOW_METADATA_BATCH));
      }
      const lookupSignal = AbortSignal.any([querySignal, AbortSignal.timeout(NOSTR_SHOW_LOOKUP_TIMEOUT_MS)]);
      await Promise.all(batches.map(async batch => {
        try {
          const result = await queryLibraryEvents(
            nostr,
            relayList,
            [{ kinds: [NOSTR_PODCAST_SHOW_KIND], authors: batch, limit: batch.length * 3 }],
            lookupSignal,
          );
          for (const event of result.events) {
            if (event.kind !== NOSTR_PODCAST_SHOW_KIND || event.created_at > now + NOSTR_SHOW_FUTURE_SKEW_S) continue;
            const previous = found.get(event.pubkey);
            if (!previous || isNewerReplaceableEvent(event, previous)) found.set(event.pubkey, event);
          }
          // Only a complete answer proves an author has no metadata; partial answers are retried later.
          for (const pubkey of batch) {
            const event = found.get(pubkey);
            if (event) rememberShowMetadata(showMetadataKey(relayKey, pubkey), event);
            else if (result.complete) rememberShowMetadata(showMetadataKey(relayKey, pubkey), null);
          }
        } catch (error) {
          // A failed lookup leaves episode-derived titles in place.
          if (querySignal.aborted) throw error;
        }
      }));
      return found;
    },
  });
}

// Last good first page of Nostr shows, per relay set, so repeat visits render immediately.
// Only plain show fields are stored (no raw events), and every value is re-validated when read.
const SHOW_CACHE_PREFIX = "ostrify-podcast-shows-v1:";
const SHOW_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface CachedShowPage {
  savedAt: number;
  shows: PodcastShow[];
  nextUntil?: number;
  pendingAuthors: string[];
}

function showCacheKey(relayKey: string): string {
  return `${SHOW_CACHE_PREFIX}${relayKey}`;
}

function isHexPubkey(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

function readShowCache(relayKey: string): CachedShowPage | undefined {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(showCacheKey(relayKey)) ?? "null");
    if (!isRecord(raw) || typeof raw.savedAt !== "number" || !Array.isArray(raw.shows)) return undefined;
    if (Date.now() - raw.savedAt > SHOW_CACHE_MAX_AGE_MS || raw.savedAt > Date.now() + NOSTR_SHOW_FUTURE_SKEW_S * 1000) return undefined;
    const shows: PodcastShow[] = [];
    for (const value of raw.shows.slice(0, NOSTR_SHOW_AUTHOR_CAP)) {
      if (!isRecord(value) || !isHexPubkey(value.pubkey) || typeof value.title !== "string") continue;
      const title = clampText(text(value.title), NOSTR_SHOW_TITLE_MAX);
      if (!title || isMockPodcastTitle(title)) continue;
      shows.push({
        id: `nostr:${value.pubkey.toLowerCase()}`,
        pubkey: value.pubkey.toLowerCase(),
        title,
        image: sanitizeUrl(typeof value.image === "string" ? value.image : undefined),
        description: clampText(typeof value.description === "string" ? value.description : undefined, NOSTR_SHOW_DESCRIPTION_MAX),
        source: "nostr",
        episodeCount: typeof value.episodeCount === "number" && Number.isFinite(value.episodeCount) ? value.episodeCount : undefined,
      });
    }
    const nextUntil = typeof raw.nextUntil === "number" && Number.isSafeInteger(raw.nextUntil) ? raw.nextUntil : undefined;
    const pendingAuthors = Array.isArray(raw.pendingAuthors) ? raw.pendingAuthors.filter(isHexPubkey).map(value => value.toLowerCase()) : [];
    return { savedAt: raw.savedAt, shows, nextUntil, pendingAuthors };
  } catch {
    return undefined;
  }
}

function writeShowCache(relayKey: string, page: CachedShowPage): void {
  try {
    localStorage.setItem(showCacheKey(relayKey), JSON.stringify({
      savedAt: page.savedAt,
      shows: page.shows.map(show => ({ pubkey: show.pubkey, title: show.title, image: show.image, description: show.description, episodeCount: show.episodeCount })),
      nextUntil: page.nextUntil,
      pendingAuthors: page.pendingAuthors,
    }));
  } catch {
    // Storage may be full or disabled; the cache is an optimization only.
  }
}

export function useNostrPodcastShows(enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const relayKey = podcastReadRelays(config).join('|');
  const queryClient = useQueryClient();
  const queryKey = ["podcast-shows", "nostr", relayKey] as const;
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: undefined as number | undefined,
    retry: 1,
    // Seed the first page from the last good copy. It's marked with its save time, so it refetches in the
    // background once older than the query's staleTime (5 minutes), and is ignored after 24 hours.
    initialData: () => {
      const cached = readShowCache(relayKey);
      if (!cached) return undefined;
      return {
        pages: [{ shows: cached.shows, pendingAuthors: cached.pendingAuthors, nextUntil: cached.nextUntil, hasMore: cached.nextUntil !== undefined, incompleteRelays: 0 }],
        pageParams: [undefined],
      };
    },
    initialDataUpdatedAt: () => readShowCache(relayKey)?.savedAt,
    queryFn: async ({ pageParam, signal: querySignal }) => {
      const signal = AbortSignal.any([querySignal, AbortSignal.timeout(NOSTR_SHOW_LOOKUP_TIMEOUT_MS)]);
      const until = pageParam;
      // The first page is small so the list appears quickly; later pages fetch in full.
      const limit = until ? NOSTR_SHOW_PAGE_SIZE : NOSTR_SHOW_FIRST_PAGE_SIZE;
      const now = Math.floor(Date.now() / 1000);
      const relayList = relayKey.split('|').filter(Boolean);
      const filters = [
        { kinds: [NOSTR_PODCAST_SHOW_KIND], limit, ...(until ? { until } : {}) },
        { kinds: [NOSTR_PODCAST_EPISODE_KIND], limit, ...(until ? { until } : {}) },
        { kinds: [1063], "#t": PODCAST_TOPICS, limit, ...(until ? { until } : {}) },
        { kinds: [1], "#t": PODCAST_TOPICS, limit, ...(until ? { until } : {}) },
      ];
      const result = await queryPodcastRelays(nostr, relayList, filters, signal);
      const podcastEvents = result.events;
      captureDiscoveredAudioEvents(nostr, podcastEvents, user?.pubkey);
      const episodesByAuthor = new Map<string, NostrEvent[]>();
      for (const event of podcastEvents) {
        // Ignore untrusted far-future timestamps, which would otherwise skew the cursor and sorting.
        if (event.created_at > now + NOSTR_SHOW_FUTURE_SKEW_S) continue;
        const isNativePodcastEpisode = event.kind === NOSTR_PODCAST_EPISODE_KIND && !!parsePodcastEpisodeTrack(event);
        const hasPodcastTopic = event.tags.some(([name, value]) => name === "t" && value && PODCAST_TOPICS.includes(value.toLowerCase()));
        const referencesFountain = event.tags.some(([name, value]) => name === "i" && (value?.startsWith("podcast:guid:") || value?.startsWith("podcast:item:guid:")));
        const isPodcastFileMetadata = event.kind === 1063 && hasPodcastTopic && !!eventToTrack(event);
        const isPodcastNoteAudio = event.kind === 1 && hasPodcastTopic && !referencesFountain && !!eventToTrack(event);
        const isTaggedAudioEpisode = isPodcastFileMetadata || isPodcastNoteAudio;
        if (!isNativePodcastEpisode && !isTaggedAudioEpisode) continue;
        const list = episodesByAuthor.get(event.pubkey) ?? [];
        list.push(event);
        episodesByAuthor.set(event.pubkey, list);
      }

      // Cap fan-out from untrusted notes. Authors with native episodes get priority.
      const allAuthors = [...episodesByAuthor.keys()].sort((a, b) => {
        const nativeA = (episodesByAuthor.get(a) ?? []).some(event => event.kind === NOSTR_PODCAST_EPISODE_KIND) ? 0 : 1;
        const nativeB = (episodesByAuthor.get(b) ?? []).some(event => event.kind === NOSTR_PODCAST_EPISODE_KIND) ? 0 : 1;
        return nativeA - nativeB;
      });
      const authors = allAuthors.slice(0, NOSTR_SHOW_AUTHOR_CAP);
      const metadata = new Map<string, NostrEvent>();
      const rememberMetadata = (event: NostrEvent) => {
        const previous = metadata.get(event.pubkey);
        if (!previous || isNewerReplaceableEvent(event, previous)) metadata.set(event.pubkey, event);
      };
      // Metadata seen on this page is fresh; remember it for later pages.
      for (const event of podcastEvents) {
        if (event.kind === NOSTR_PODCAST_SHOW_KIND && event.created_at <= now + NOSTR_SHOW_FUTURE_SKEW_S) {
          rememberMetadata(event);
          rememberShowMetadata(showMetadataKey(relayKey, event.pubkey), metadata.get(event.pubkey) ?? event);
        }
      }

      // Use cached metadata now. Authors still missing it are resolved by the metadata query, not here.
      const pendingAuthors: string[] = [];
      for (const pubkey of authors) {
        if (metadata.has(pubkey)) continue;
        const cached = readShowMetadataCache(showMetadataKey(relayKey, pubkey));
        if (cached?.event) metadata.set(pubkey, cached.event);
        else if (!cached) pendingAuthors.push(pubkey);
      }

      const shows = new Map<string, PodcastShow>();
      // Only authors with episodes in this result become shows. Metadata alone is not enough, so a slow
      // relay can delay a show but never shows an empty one.
      const showAuthors = new Set(authors);
      for (const pubkey of showAuthors) {
        const episodes = episodesByAuthor.get(pubkey) ?? [];
        const event = metadata.get(pubkey);
        const episode = episodes.sort((a, b) => b.created_at - a.created_at)[0];
        // Episode tags are untrusted; they are only a fallback when no show metadata exists.
        const title = clampText(text(event?.tags.find(([name]) => name === "title")?.[1]), NOSTR_SHOW_TITLE_MAX) || clampText(text(episode?.tags.find(([name]) => name === "podcast")?.[1]), NOSTR_SHOW_TITLE_MAX) || "Podcast";
        shows.set(pubkey, {
          id: `nostr:${pubkey}`,
          pubkey,
          title,
          image: sanitizeUrl(event?.tags.find(([name]) => name === "image")?.[1]) ?? sanitizeUrl(episode?.tags.find(([name]) => name === "image")?.[1]),
          description: clampText(event?.tags.find(([name]) => name === "description")?.[1], NOSTR_SHOW_DESCRIPTION_MAX),
          source: "nostr",
          episodeCount: episodes.length,
          event: event ?? episode,
        });
      }
      // Always merge with what this page already showed: a refetch can add or update shows, but it should
      // never make a page shrink. Losing shows on refetch is what made the list drop from 41 to 14.
      const cached = cachedPodcastPage<{ shows: PodcastShow[]; nextUntil?: number }>(queryClient, queryKey, pageParam);
      const merged = new Map((cached?.shows ?? []).map(show => [show.id, show]));
      for (const show of shows.values()) {
        const previous = merged.get(show.id);
        merged.set(show.id, previous && show.title === 'Podcast' && previous.title !== 'Podcast' ? { ...show, title: previous.title, image: show.image ?? previous.image, description: show.description ?? previous.description } : show);
      }
      const pageShows = [...merged.values()].filter(show => !isMockPodcastTitle(show.title)).sort((a, b) => (b.episodeCount ?? 0) - (a.episodeCount ?? 0) || a.title.localeCompare(b.title));
      const nextBoundary = podcastNextUntil(result.eventsByRelay, [NOSTR_PODCAST_SHOW_KIND, NOSTR_PODCAST_EPISODE_KIND, 1063, NOSTR_NOTE_KIND], limit);
      const mergedUntil = cached?.nextUntil === undefined ? nextBoundary : nextBoundary === undefined ? cached.nextUntil : Math.max(cached.nextUntil, nextBoundary);
      // A refetch can return fewer events than the first load did. If it yields no usable cursor,
      // keep the cursor we already had for this page, so later pages stay reachable.
      const previousUntil = until !== undefined ? previousNextUntil(queryClient, queryKey, until) : undefined;
      const nextUntil = safeNextUntil(mergedUntil, until, now) ?? safeNextUntil(previousUntil, until, now);
      // Save the first page. A complete answer replaces the saved copy. A partial answer (some relays silent)
      // only adds to it, so a slow load can never shrink a list that was saved in full earlier.
      if (until === undefined && pageShows.length > 0) {
        const saved = readShowCache(relayKey);
        const toSave = result.incompleteRelays.length && saved
          ? [...new Map([...saved.shows, ...pageShows].map(show => [show.id, show])).values()]
          : pageShows;
        writeShowCache(relayKey, { savedAt: Date.now(), shows: toSave, nextUntil, pendingAuthors });
      }
      return { shows: pageShows, pendingAuthors, nextUntil, hasMore: nextUntil !== undefined, incompleteRelays: result.incompleteRelays.length };
    },
    getNextPageParam: (lastPage) => lastPage.nextUntil,
    staleTime: 5 * 60 * 1000,
  });

  const pendingAuthors = useMemo(
    () => [...new Set((query.data?.pages ?? []).flatMap(page => page.pendingAuthors ?? []))].sort(),
    [query.data],
  );
  const metadata = useNostrShowMetadata(relayKey, pendingAuthors, enabled);
  // Fill in metadata as it arrives. Episode-derived titles stay until then.
  const data = useMemo(() => {
    const byPubkey = metadata.data;
    return (query.data?.pages.flatMap(page => page.shows) ?? []).map(show => {
      const event = show.pubkey ? byPubkey?.get(show.pubkey) : undefined;
      if (!event) return show;
      return {
        ...show,
        title: clampText(text(event.tags.find(([name]) => name === "title")?.[1]), NOSTR_SHOW_TITLE_MAX) || show.title,
        image: sanitizeUrl(event.tags.find(([name]) => name === "image")?.[1]) ?? show.image,
        description: clampText(event.tags.find(([name]) => name === "description")?.[1], NOSTR_SHOW_DESCRIPTION_MAX) ?? show.description,
        event,
      };
    }).filter(show => !isMockPodcastTitle(show.title));
  }, [query.data, metadata.data]);
  return { ...query, data, incompleteRelays: Math.max(0, ...(query.data?.pages.map(page => page.incompleteRelays ?? 0) ?? [])), hasNextPage: query.data?.pages.at(-1)?.hasMore ?? false, isEnrichingMetadata: metadata.isFetching };
}

/** Resolve a NIP-73 podcast feed GUID to its Fountain show metadata. */
async function lookupFountainShowUncached(feedGuid: string, signal: AbortSignal): Promise<PodcastShow | null> {
  if (!EPISODE_GUID_RE.test(feedGuid)) return null;
  const data = await withFountainLookupRetries(async attemptSignal => {
    const result = await fetch(`${FOUNTAIN_API}/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: `podcast:guid:${feedGuid}` }),
      signal: attemptSignal,
    });
    if (result.status === 404) return null;
    if (!result.ok) throw new FountainLookupError(`Fountain returned ${result.status}`, result.status, retryAfterMs(result));
    return await result.json() as unknown;
  }, signal);
  if (!isRecord(data) || !Array.isArray(data.hits)) return null;
  for (const value of data.hits) {
    if (!isRecord(value)) continue;
    const show = fountainShowFromHit(value, feedGuid);
    if (show) {
      return show;
    }
  }
  return null;
}

/** Load a Fountain show and its Nostr-referenced playable episodes in small pages. */
export function useFountainShow(feedGuid: string | undefined) {
  return useQuery({
    queryKey: ["fountain-show", feedGuid ?? "", FOUNTAIN_API],
    enabled: !!feedGuid && EPISODE_GUID_RE.test(feedGuid),
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }): Promise<PodcastShow | null> => {
      if (!feedGuid || !EPISODE_GUID_RE.test(feedGuid)) return null;
      return lookupFountainShow(feedGuid, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
    },
  });
}

async function lookupFountainShow(feedGuid: string, signal: AbortSignal): Promise<PodcastShow | null> {
  return withFountainLookupCache(`${FOUNTAIN_API}:show:${feedGuid}`, signal, lookupSignal => lookupFountainShowUncached(feedGuid, lookupSignal));
}

function parseRssDuration(value: string): number | undefined {
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
  }
  const parts = trimmed.split(":").map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(part => !Number.isFinite(part) || part < 0)) return undefined;
  const seconds = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  return seconds > 0 ? seconds : undefined;
}

function rssElement(parent: Document | Element, localName: string): Element | null {
  return parent.getElementsByTagNameNS("*", localName).item(0);
}

/**
 * Podcasting 2.0 `<podcast:value>` (value4value). Only the main payee is used:
 * the non-fee `lnaddress` recipient with the largest split. Node (keysend)
 * recipients and fee-only addresses are intentionally ignored.
 */
export function mainLightningAddress(channel: Element): string | undefined {
  // Match by local name: the podcast namespace URI differs across feeds in the wild.
  const valueBlock = Array.from(channel.children).find(element => element.localName === "value" && element.getAttribute("type") === "lightning");
  if (!valueBlock) return undefined;
  const candidates = Array.from(valueBlock.children)
    .filter(element => element.localName === "valueRecipient"
      && (element.getAttribute("type") ?? "").trim().toLowerCase() === "lnaddress"
      && !isFeeRecipient(element.getAttribute("fee")))
    .map(element => ({ address: element.getAttribute("address")?.trim() ?? "", split: Number(element.getAttribute("split") ?? "0") }))
    .filter(({ address, split }) => LIGHTNING_ADDRESS_RE.test(address) && Number.isFinite(split) && split > 0)
    .sort((a, b) => b.split - a.split);
  return candidates[0]?.address;
}

export function parseFountainRss(xml: string, show: PodcastShow): Track[] {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("The Fountain RSS feed could not be parsed");
  const channel = document.querySelector("channel");
  if (!channel) throw new Error("The Fountain RSS feed is missing its channel");
  const channelImage = sanitizeUrl(rssElement(channel, "image")?.getAttribute("href") ?? channel.querySelector("image > url")?.textContent ?? show.image);
  const lightningAddress = mainLightningAddress(channel);
  return Array.from(channel.querySelectorAll("item")).flatMap((item, index) => {
    const title = text(item.querySelector("title")?.textContent);
    const enclosure = sanitizeUrl(item.querySelector("enclosure")?.getAttribute("url"));
    if (!title || !enclosure) return [];
    const guid = text(item.querySelector("guid")?.textContent) ?? enclosure;
    const fountainLink = sanitizeUrl(item.querySelector("link")?.textContent);
    const fountainEpisodeId = fountainLink ? /^https:\/\/fountain\.fm\/episode\/([A-Za-z0-9]{20})$/.exec(fountainLink)?.[1] : undefined;
    const image = sanitizeUrl(rssElement(item, "image")?.getAttribute("href")) ?? channelImage;
    const published = text(item.querySelector("pubDate")?.textContent);
    const createdAt = published ? Math.floor(Date.parse(published) / 1000) : 0;
    const duration = parseRssDuration(rssElement(item, "duration")?.textContent ?? "");
    return [{
      id: fountainEpisodeId ? `fountain:episode:id:${fountainEpisodeId}` : `fountain-rss:${show.feedGuid ?? show.id}:${encodeURIComponent(guid)}`,
      source: "fountain" as const,
      showId: show.feedGuid ? `fountain:show:id:${show.feedGuid}` : undefined,
      podcastGuid: cleanPodcastGuid(show.feedGuid),
      episodeGuid: cleanPodcastGuid(guid),
      lightningAddress: mainLightningAddress(item) ?? lightningAddress,
      url: enclosure,
      title,
      artist: show.title,
      album: text(channel.querySelector("title")?.textContent) ?? show.title,
      image,
      pubkey: "",
      duration,
      kind: "podcast" as const,
      topics: ["podcast", "fountain"],
      createdAt: Number.isFinite(createdAt) ? createdAt : index,
    }];
  }).sort((a, b) => b.createdAt - a.createdAt);
}

function normalizePodcastFeedUrl(value: string | undefined): string | undefined {
  const safeUrl = sanitizeUrl(value);
  if (!safeUrl) return undefined;
  try {
    const url = new URL(safeUrl);
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

async function fetchPodcastIndexEpisodesForFeed(show: PodcastShow, signal: AbortSignal): Promise<Track[] | null> {
  const exactFeedUrl = normalizePodcastFeedUrl(show.feedUrl);
  const podcastGuid = show.feedGuid?.trim();
  if (!exactFeedUrl || !podcastGuid) return null;

  let feed: Record<string, unknown> | undefined;
  let guidLookupError: Error | undefined;
  try {
    const guidResponse = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byguid?guid=${encodeURIComponent(podcastGuid)}`, { signal });
    if (!guidResponse.ok) throw podcastIndexError(guidResponse, "Looking up Fountain podcast GUID in Podcast Index");
    const guidData: unknown = await guidResponse.json();
    if (!isRecord(guidData)) throw new Error("Invalid Podcast Index GUID response");
    const guidFeed = isRecord(guidData.feed) ? guidData.feed : Array.isArray(guidData.feeds) ? guidData.feeds.find(isRecord) : undefined;
    const returnedGuid = text(guidFeed?.podcastGuid);
    if (guidFeed && (!returnedGuid || returnedGuid.toLocaleLowerCase() === podcastGuid.toLocaleLowerCase())) feed = guidFeed;
  } catch (error) {
    if (signal.aborted) throw error;
    guidLookupError = error instanceof Error ? error : new Error("Podcast Index GUID lookup failed");
  }

  if (!feed) {
    try {
      const feedResponse = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byfeedurl?url=${encodeURIComponent(exactFeedUrl)}`, { signal });
      if (!feedResponse.ok) throw podcastIndexError(feedResponse, "Looking up Fountain RSS feed in Podcast Index");
      const feedData: unknown = await feedResponse.json();
      if (!isRecord(feedData) || !Array.isArray(feedData.feeds)) throw new Error("Invalid Podcast Index feed response");
      feed = feedData.feeds.find((candidate): candidate is Record<string, unknown> => {
        if (!isRecord(candidate)) return false;
        const candidateUrl = normalizePodcastFeedUrl(text(candidate.url));
        return !!candidateUrl && candidateUrl === exactFeedUrl;
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const feedUrlError = error instanceof Error ? error.message : "Podcast Index feed URL lookup failed";
      if (guidLookupError) throw new Error(`${guidLookupError.message}; ${feedUrlError}`, { cause: error });
      throw error;
    }
  }
  if (!feed) return null;

  const feedId = typeof feed.id === "number" && Number.isInteger(feed.id) && feed.id > 0 ? feed.id : undefined;
  if (!feedId) return null;
  const feedGuid = cleanPodcastGuid(text(feed.podcastGuid) ?? show.feedGuid);
  const feedLightning = parsePodcastIndexLightningAddress(feed.value);
  const episodeEndpoint = `${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${feedId}`;
  const episodesResponse = await fetch(episodeEndpoint, { signal });
  if (!episodesResponse.ok) throw podcastIndexError(episodesResponse, "Loading Podcast Index episodes");
  const episodesData: unknown = await episodesResponse.json();
  if (!isRecord(episodesData) || !Array.isArray(episodesData.items)) throw new Error("Invalid Podcast Index episodes response");

  return episodesData.items.map((value): Track | null => {
    if (!isRecord(value)) return null;
    const enclosure = sanitizeUrl(text(value.enclosureUrl));
    const title = text(value.title);
    if (!enclosure || !title) return null;
    const publishedAt = typeof value.datePublished === "number" && Number.isFinite(value.datePublished) ? value.datePublished : 0;
    const episodeId = typeof value.id === "number" && Number.isInteger(value.id) && value.id > 0 ? value.id : undefined;
    return {
      id: episodeId ? `podcast-index:episode:id:${episodeId}` : `podcast-index:${exactFeedUrl}:${publishedAt}:${title}`,
      source: "podcast-index",
      showId: feedId ? `podcast-index:${feedId}` : `fountain:show:id:${show.feedGuid ?? show.id}`,
      podcastGuid: feedGuid,
      episodeGuid: cleanPodcastGuid(text(value.guid)),
      podcastIndexEpisodeId: episodeId,
      url: enclosure,
      title,
      artist: text(value.feedTitle) ?? show.title,
      image: sanitizeUrl(text(value.image) ?? text(value.feedImage) ?? show.image),
      lightningAddress: parsePodcastIndexLightningAddress(value.value) ?? feedLightning,
      pubkey: "",
      duration: typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration > 0 ? value.duration : undefined,
      kind: "podcast",
      topics: ["podcast"],
      createdAt: publishedAt,
    };
  }).filter((track): track is Track => !!track).sort((left, right) => right.createdAt - left.createdAt);
}

/** Read playable items from Fountain RSS, using Podcast Index GUID then exact feed URL as fallback. */
export function useFountainRssEpisodes(show: PodcastShow | null | undefined) {
  return useQuery({
    queryKey: ["fountain-rss-episodes", show?.feedUrl ?? "", show?.feedGuid ?? "", FOUNTAIN_API],
    enabled: !!show?.feedUrl && !!show.feedGuid,
    staleTime: 10 * 60 * 1000,
    retry: 1,
    queryFn: async ({ signal }) => {
      if (!show?.feedUrl || !show.feedGuid) return [] as Track[];
      let rssTracks: Track[] = [];
      let rssError: Error | undefined;
      try {
        const response = await fetch(`${FOUNTAIN_API}/rss?url=${encodeURIComponent(show.feedUrl)}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
        if (!response.ok) throw new Error(`Fountain RSS returned ${response.status}`);
        rssTracks = parseFountainRss(await response.text(), show);
        if (rssTracks.length) return rssTracks;
      } catch (error) {
        if (signal.aborted) throw error;
        rssError = error instanceof Error ? error : new Error("Fountain RSS could not be loaded");
      }

      const fallbackErrors: string[] = [];
      try {
        const response = await fetch(`${FOUNTAIN_API}/rss/by-guid?guid=${encodeURIComponent(show.feedGuid)}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) });
        if (!response.ok) throw new Error(`Fountain GUID RSS proxy returned ${response.status}`);
        const fountainTracks = parseFountainRss(await response.text(), show);
        if (fountainTracks.length) return fountainTracks;
        fallbackErrors.push("Fountain GUID RSS feed had no playable episodes");
      } catch (error) {
        if (signal.aborted) throw error;
        fallbackErrors.push(error instanceof Error ? error.message : "Fountain GUID RSS fallback failed");
      }

      try {
        const podcastIndexTracks = await fetchPodcastIndexEpisodesForFeed(show, signal);
        if (podcastIndexTracks?.length) return podcastIndexTracks;
        fallbackErrors.push("No Podcast Index GUID/feed match or playable episodes were available");
      } catch (error) {
        if (signal.aborted) throw error;
        fallbackErrors.push(error instanceof Error ? error.message : "Podcast Index fallback failed");
      }

      if (rssError) throw new Error(`${rssError.message}; ${fallbackErrors.join("; ")}`);
      return rssTracks;
    },
  });
}

interface FountainShowsPageParam {
  feedUntil?: number;
  itemUntil?: number;
  taggedUntil?: number;
  feedDone: boolean;
  itemDone: boolean;
  taggedDone: boolean;
  pendingFeedGuids: string[];
}

interface FountainShowsPage {
  shows: PodcastShow[];
  nextPage?: FountainShowsPageParam;
  lookupFailures: FountainShowLookupFailure[];
}

// Last good first page of Fountain shows, per relay set. Keeps shows visible while
// a refresh or pagination lookup is slow, and never shrinks a loaded page.
const FOUNTAIN_SHOW_CACHE_PREFIX = "ostrify-fountain-shows-v1:";
const FOUNTAIN_SHOW_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FOUNTAIN_SHOW_CACHE_MAX_SHOWS = 200;

function fountainShowsCacheKey(relayKey: string): string {
  return `${FOUNTAIN_SHOW_CACHE_PREFIX}${relayKey}`;
}

function readCachedFountainNextPage(value: unknown): FountainShowsPageParam | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.feedDone !== "boolean" || typeof value.itemDone !== "boolean" || typeof value.taggedDone !== "boolean" || !Array.isArray(value.pendingFeedGuids)) return undefined;
  const cursor = (candidate: unknown) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0 ? candidate : undefined;
  return {
    feedUntil: cursor(value.feedUntil),
    itemUntil: cursor(value.itemUntil),
    taggedUntil: cursor(value.taggedUntil),
    feedDone: value.feedDone,
    itemDone: value.itemDone,
    taggedDone: value.taggedDone,
    pendingFeedGuids: value.pendingFeedGuids.filter((guid): guid is string => typeof guid === "string" && EPISODE_GUID_RE.test(guid)).slice(0, 256),
  };
}

function readFountainShowsCache(relayKey: string): { savedAt: number; shows: PodcastShow[]; nextPage?: FountainShowsPageParam } | undefined {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(fountainShowsCacheKey(relayKey)) ?? "null");
    if (!isRecord(raw) || typeof raw.savedAt !== "number" || !Array.isArray(raw.shows)) return undefined;
    if (Date.now() - raw.savedAt > FOUNTAIN_SHOW_CACHE_MAX_AGE_MS || raw.savedAt > Date.now() + NOSTR_SHOW_FUTURE_SKEW_S * 1000) return undefined;
    const shows: PodcastShow[] = [];
    const seen = new Set<string>();
    for (const value of raw.shows.slice(0, FOUNTAIN_SHOW_CACHE_MAX_SHOWS)) {
      if (!isRecord(value) || typeof value.id !== "string" || !/^fountain:show:id:[A-Za-z0-9]{20}$/.test(value.id) || typeof value.title !== "string") continue;
      const title = clampText(text(value.title), NOSTR_SHOW_TITLE_MAX);
      const feedGuid = typeof value.feedGuid === "string" && EPISODE_GUID_RE.test(value.feedGuid) ? value.feedGuid : undefined;
      const feedUrl = sanitizeUrl(typeof value.feedUrl === "string" ? value.feedUrl : undefined);
      if (!title || !feedGuid || !feedUrl || seen.has(value.id)) continue;
      seen.add(value.id);
      shows.push({
        id: value.id,
        title,
        image: sanitizeUrl(typeof value.image === "string" ? value.image : undefined),
        description: clampText(typeof value.description === "string" ? value.description : undefined, NOSTR_SHOW_DESCRIPTION_MAX),
        publisher: clampText(typeof value.publisher === "string" ? value.publisher : undefined, 200),
        source: "fountain",
        episodeCount: typeof value.episodeCount === "number" && Number.isFinite(value.episodeCount) ? value.episodeCount : undefined,
        feedGuid,
        feedUrl,
        website: sanitizeUrl(typeof value.website === "string" ? value.website : undefined),
      });
    }
    const nextPage = readCachedFountainNextPage(raw.nextPage);
    return shows.length ? { savedAt: raw.savedAt, shows, nextPage } : undefined;
  } catch {
    return undefined;
  }
}

function writeFountainShowsCache(relayKey: string, page: { savedAt: number; shows: PodcastShow[]; nextPage?: FountainShowsPageParam }): void {
  try {
    localStorage.setItem(fountainShowsCacheKey(relayKey), JSON.stringify({
      savedAt: page.savedAt,
      shows: page.shows.slice(0, FOUNTAIN_SHOW_CACHE_MAX_SHOWS).map(show => ({
        id: show.id,
        title: show.title,
        image: show.image,
        description: show.description,
        publisher: show.publisher,
        episodeCount: show.episodeCount,
        feedGuid: show.feedGuid,
        feedUrl: show.feedUrl,
        website: show.website,
      })),
      nextPage: page.nextPage,
    }));
  } catch {
    // Storage may be full or disabled; the cache is an optimization only.
  }
}

/** NIP-73 show GUIDs discovered in Nostr notes, resolved to Fountain records. */
export function useFountainPodcastShows(enabled = true) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const relayKey = podcastReadRelays(config).join('|');
  const queryClient = useQueryClient();
  const [isRetryingLookups, setIsRetryingLookups] = useState(false);
  const initialPageParam: FountainShowsPageParam = {
    feedDone: false,
    itemDone: false,
    taggedDone: false,
    pendingFeedGuids: [],
  };
  const queryKey = ["podcast-shows", "fountain", relayKey] as const;
  const progressKey = ["podcast-shows", "fountain", "progress", relayKey] as const;
  // Shows the progress another query saves; `skipToken` marks it as a query that never fetches itself.
  const progressQuery = useQuery<FountainShowProgress>({ queryKey: progressKey, queryFn: skipToken, initialData: EMPTY_SHOW_PROGRESS });
  const progress = progressQuery.data ?? EMPTY_SHOW_PROGRESS;
  const progressShows = Array.isArray(progress.shows) ? progress.shows : [];
  const progressFailures = Array.isArray(progress.failures) ? progress.failures.map(normalizeFountainShowLookupFailure).filter((item): item is FountainShowLookupFailure => !!item) : [];
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam,
    retry: 1,
    // Seed the first page from the last good copy so a repeat visit renders immediately.
    initialData: () => {
      const cached = readFountainShowsCache(relayKey);
      if (!cached) return undefined;
      return {
        pages: [{ shows: cached.shows, nextPage: cached.nextPage, lookupFailures: [] }],
        pageParams: [initialPageParam],
      };
    },
    initialDataUpdatedAt: () => readFountainShowsCache(relayKey)?.savedAt,
    queryFn: async ({ pageParam, signal: querySignal }): Promise<FountainShowsPage> => {
      const pageTimeoutSignal = AbortSignal.timeout(FOUNTAIN_PAGE_BUDGET_MS);
      const pageSignal = AbortSignal.any([querySignal, pageTimeoutSignal]);
      const relayList = relayKey.split('|').filter(Boolean);
      const isFirstPage = !pageParam.feedUntil && !pageParam.itemUntil && !pageParam.taggedUntil && !pageParam.feedDone && !pageParam.itemDone && !pageParam.taggedDone && pageParam.pendingFeedGuids.length === 0;
      const existingData = queryClient.getQueryData<InfiniteData<FountainShowsPage, FountainShowsPageParam>>(queryKey);
      const existingIndex = existingData?.pageParams.findIndex(param => JSON.stringify(param) === JSON.stringify(pageParam)) ?? -1;
      const existingPage = existingIndex >= 0 ? existingData?.pages[existingIndex] : isFirstPage ? existingData?.pages[0] : undefined;
      const savedPage = isFirstPage ? readFountainShowsCache(relayKey) : undefined;
      const carriedShows = new Map<string, PodcastShow>();
      for (const show of existingPage?.shows ?? []) carriedShows.set(show.id, show);
      for (const show of savedPage?.shows ?? []) carriedShows.set(show.id, show);
      let feedUntil = pageParam.feedUntil;
      let itemUntil = pageParam.itemUntil;
      let taggedUntil = pageParam.taggedUntil;
      let feedDone = pageParam.feedDone;
      let itemDone = pageParam.itemDone;
      let taggedDone = pageParam.taggedDone;
      const pendingFeedGuids = [...pageParam.pendingFeedGuids];
      const lookupFailures: FountainShowLookupFailure[] = [];
      const shows: PodcastShow[] = [];
      const seenGuids = new Set<string>();
      const episodeCounts = new Map<string, number>();
      const currentProgress = queryClient.getQueryData<FountainShowProgress>(progressKey);
      const progressShowMap = new Map((currentProgress?.shows ?? progressShows).map(show => [show.id, show]));
      const progressLookupFailures: FountainShowLookupFailure[] = [];
      const updateProgress = (isResolving: boolean) => {
        queryClient.setQueryData<FountainShowProgress>(progressKey, {
          shows: [...progressShowMap.values()],
          failures: [...progressLookupFailures],
          isResolving,
        });
      };
      updateProgress(true);
      let scanCount = 0;
      let lookupAttempts = 0;

      try {
        // Keep scanning older relay results until we find a useful batch of shows,
        // exhaust the three independent Nostr filters, or hit the page budget.
        while (
          !pageSignal.aborted
          && shows.length < FOUNTAIN_MAX_REFERENCE_BATCH
          && scanCount < 5
          && lookupAttempts < FOUNTAIN_MAX_LOOKUP_ATTEMPTS_PER_PAGE
        ) {
          if (!pendingFeedGuids.length) {
            const scanFilter = (filter: NostrFilter, done: boolean) => {
              if (done) return Promise.resolve(undefined);
              return queryPodcastRelays(nostr, relayList, [filter], pageSignal).catch(error => {
                if (querySignal.aborted) throw error;
                // A failed filter stays unfinished so another filter's results are still used.
                return undefined;
              });
            };
            const [feedResult, itemResult, taggedResult] = await Promise.all([
              scanFilter({ kinds: [NOSTR_NOTE_KIND], "#k": ["podcast:guid"], limit: FOUNTAIN_REFERENCE_SCAN_PAGE, ...(feedUntil ? { until: feedUntil } : {}) }, feedDone),
              scanFilter({ kinds: [NOSTR_NOTE_KIND], "#k": ["podcast:item:guid"], limit: FOUNTAIN_REFERENCE_SCAN_PAGE, ...(itemUntil ? { until: itemUntil } : {}) }, itemDone),
              scanFilter({ kinds: [NOSTR_NOTE_KIND], "#t": ["podcast"], limit: FOUNTAIN_REFERENCE_SCAN_PAGE, ...(taggedUntil ? { until: taggedUntil } : {}) }, taggedDone),
            ]);
            const feedEvents = feedResult?.events ?? [];
            const itemEvents = itemResult?.events ?? [];
            const taggedEvents = taggedResult?.events ?? [];
            const feedIncomplete = !feedDone && (!feedResult || feedResult.incompleteRelays.length > 0);
            const itemIncomplete = !itemDone && (!itemResult || itemResult.incompleteRelays.length > 0);
            const taggedIncomplete = !taggedDone && (!taggedResult || taggedResult.incompleteRelays.length > 0);
            if (!feedEvents.length && !itemEvents.length && !taggedEvents.length && (feedIncomplete || itemIncomplete || taggedIncomplete)) {
              if (querySignal.aborted) throw querySignal.reason;
              if (pageTimeoutSignal.aborted) break;
              // Keep any partial results already found; only a cold empty answer is retried.
              if (shows.length || carriedShows.size || progressShowMap.size) break;
              // A fast empty relay must not turn a slow catalog relay into an empty catalog.
              throw new Error("Podcast relays did not finish answering.");
            }
            const scannedEvents = [feedEvents, itemEvents, taggedEvents];
            const incompleteFlags = [feedIncomplete, itemIncomplete, taggedIncomplete];
            for (const [index, events] of scannedEvents.entries()) {
              const oldest = events.length ? Math.min(...events.map(event => event.created_at)) : undefined;
              const cursor = oldest !== undefined ? oldest - 1 : undefined;
              const done = events.length ? events.length < FOUNTAIN_REFERENCE_SCAN_PAGE && !incompleteFlags[index] : !incompleteFlags[index];
              if (index === 0) {
                feedUntil = cursor ?? feedUntil;
                feedDone = done;
              } else if (index === 1) {
                itemUntil = cursor ?? itemUntil;
                itemDone = done;
              } else {
                taggedUntil = cursor ?? taggedUntil;
                taggedDone = done;
              }
              for (const event of events) {
                const itemReference = event.tags.find(([name, value]) => name === "i" && value?.startsWith("podcast:item:guid:"))?.[1];
                const feedReference = event.tags.find(([name, value]) => name === "i" && value?.startsWith("podcast:guid:"))?.[1];
                const itemGuid = itemReference?.slice("podcast:item:guid:".length);
                const feedGuid = feedReference?.slice("podcast:guid:".length);
                if (itemGuid && feedGuid && EPISODE_GUID_RE.test(itemGuid) && EPISODE_GUID_RE.test(feedGuid)) {
                  episodeCounts.set(feedGuid, (episodeCounts.get(feedGuid) ?? 0) + 1);
                }
                if (!feedGuid || !EPISODE_GUID_RE.test(feedGuid) || (itemGuid && itemGuid === feedGuid)) continue;
                if (!seenGuids.has(feedGuid)) {
                  seenGuids.add(feedGuid);
                  pendingFeedGuids.push(feedGuid);
                }
              }
            }
            scanCount += 1;
          }

          if (!pendingFeedGuids.length) continue;
          if (pageSignal.aborted) break;
          const batch = pendingFeedGuids.splice(0, FOUNTAIN_SHOWS_PER_LOOKUP_BATCH);
          lookupAttempts += batch.length;
          const timedOutGuids: string[] = [];
          await Promise.all(batch.map(async guid => {
            try {
              const show = await lookupFountainShow(guid, pageSignal);
              if (show) {
                const enriched = { ...show, episodeCount: episodeCounts.get(show.feedGuid ?? "") ?? 0 };
                shows.push(enriched);
                progressShowMap.set(enriched.id, enriched);
                updateProgress(true);
              }
            } catch (error) {
              if (querySignal.aborted) return;
              if (pageTimeoutSignal.aborted) {
                // The shared lookup continues in the background; keep this GUID
                // pending so the next page can reuse its result.
                timedOutGuids.push(guid);
                return;
              }
              const failure = { guid, failure: describeFountainFailure(error) };
              lookupFailures.push(failure);
              progressLookupFailures.push(failure);
            }
            updateProgress(true);
          }));
          if (querySignal.aborted) throw querySignal.reason;
          if (timedOutGuids.length) pendingFeedGuids.unshift(...timedOutGuids);
          if (pageTimeoutSignal.aborted) break;
        }
      } catch (error) {
        queryClient.setQueryData<FountainShowProgress>(progressKey, current => ({
          shows: current?.shows ?? [],
          failures: current?.failures ?? [],
          isResolving: false,
        }));
        throw error;
      }

      for (const show of shows) carriedShows.set(show.id, show);
      const pageShows = [...carriedShows.values()].sort((a, b) => a.title.localeCompare(b.title));
      const hasMore = pendingFeedGuids.length > 0 || !feedDone || !itemDone || !taggedDone;
      const nextPage: FountainShowsPageParam | undefined = hasMore ? {
        feedUntil,
        itemUntil,
        taggedUntil,
        feedDone,
        itemDone,
        taggedDone,
        pendingFeedGuids,
      } : undefined;
      if (isFirstPage && pageShows.length > 0) {
        writeFountainShowsCache(relayKey, { savedAt: Date.now(), shows: pageShows, nextPage });
      }
      updateProgress(false);
      return { shows: pageShows, nextPage, lookupFailures };
    },
    getNextPageParam: lastPage => lastPage.nextPage,
    staleTime: 5 * 60 * 1000,
  });
  const lookupFailures = [...new Map([
    ...(query.data?.pages.flatMap(page => page.lookupFailures) ?? []).map(normalizeFountainShowLookupFailure).filter((item): item is FountainShowLookupFailure => !!item),
    ...progressFailures,
  ].map(item => [item.guid, item])).values()];
  const fountainLookupFailureSummary = summarizeFountainFailures(lookupFailures.map(item => item.failure));
  const retryFountainShowLookups = async () => {
    const current = queryClient.getQueryData<typeof query.data>(queryKey);
    const pendingFailures = queryClient.getQueryData<FountainShowProgress>(progressKey)?.failures ?? lookupFailures;
    if (!pendingFailures.length || isRetryingLookups) return;
    setIsRetryingLookups(true);
    try {
      const pending = current
        ? current.pages.flatMap((page, pageIndex) => page.lookupFailures.map(({ guid }) => ({ guid, pageIndex })))
        : pendingFailures.map(({ guid }) => ({ guid, pageIndex: 0 }));
      const signal = AbortSignal.timeout(30000);
      const results = await Promise.allSettled(pending.map(({ guid }) => lookupFountainShow(guid, signal)));
      const recoveredByPage = new Map<number, PodcastShow[]>();
      const failuresByPage = new Map<number, { guid: string; failure: FountainLookupFailure }[]>();
      const recoveredProgressShows: PodcastShow[] = [];
      const retryProgressFailures: FountainShowLookupFailure[] = [];
      results.forEach((result, index) => {
        const { guid, pageIndex } = pending[index];
        if (result.status === "fulfilled") {
          if (result.value) {
            recoveredByPage.set(pageIndex, [...(recoveredByPage.get(pageIndex) ?? []), result.value]);
            recoveredProgressShows.push(result.value);
          }
        } else {
          if (signal.aborted) throw result.reason;
          const failure = { guid, failure: describeFountainFailure(result.reason) };
          failuresByPage.set(pageIndex, [...(failuresByPage.get(pageIndex) ?? []), failure]);
          retryProgressFailures.push(failure);
        }
      });
      queryClient.setQueryData<FountainShowProgress>(progressKey, data => {
        const showsById = new Map((data?.shows ?? []).map(show => [show.id, show]));
        for (const show of recoveredProgressShows) showsById.set(show.id, show);
        return { shows: [...showsById.values()], failures: retryProgressFailures, isResolving: false };
      });
      if (current) {
        queryClient.setQueryData<typeof query.data>(queryKey, data => {
          if (!data) return data;
          const pages = data.pages.map((page, pageIndex) => {
            const recovered = recoveredByPage.get(pageIndex) ?? [];
            return { ...page, shows: [...page.shows, ...recovered], lookupFailures: failuresByPage.get(pageIndex) ?? [] };
          });
          return { ...data, pages };
        });
      }
    } finally {
      setIsRetryingLookups(false);
    }
  };
  const showMap = new Map<string, PodcastShow>();
  for (const page of query.data?.pages ?? []) for (const show of page.shows) showMap.set(show.id, show);
  for (const show of progressShows) showMap.set(show.id, show);
  const data = [...showMap.values()].sort((a, b) => a.title.localeCompare(b.title));
  const isResolvingFountainShows = progress.isResolving;
  return { ...query, data, hasNextPage: query.hasNextPage ?? false, lookupFailures, fountainLookupFailureSummary, retryFountainShowLookups, isRetryingFountainLookups: isRetryingLookups, isResolvingFountainShows };
}

export function usePodcastFavorites(enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const readRelayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelays).join("|");
  const queryKey = [PODCAST_LIBRARY_QUERY_KEY, user?.pubkey ?? "", readRelayKey];
  const coverage = useLibraryCoverage(queryKey);
  useLibraryRevision(user?.pubkey ?? '', PODCAST_FAVORITES_KIND, 'favorite-podcasts');
  const query = useQuery({
    queryKey,
    enabled: enabled && !!user && !!readRelayKey,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    placeholderData: (previousData: PodcastFavorite[] | undefined, previousQuery) =>
      previousQuery?.queryKey[1] === user?.pubkey ? previousData : undefined,
    queryFn: async ({ signal }) => {
      if (!user || !readRelayKey) return [] as PodcastFavorite[];
      const result = await queryLibraryEvents(
        nostr,
        readRelayKey.split("|"),
        [{ kinds: [PODCAST_FAVORITES_KIND], authors: [user.pubkey], limit: 10 }],
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        libraryReadRetryOptions(queryClient, queryKey),
      );
      saveLibraryCoverage(queryClient, queryKey, result);
      const recent = recentLibraryEvent(user.pubkey, PODCAST_FAVORITES_KIND, 'favorite-podcasts');
      const event = reconcileLibraryEvent(queryClient, user.pubkey, PODCAST_FAVORITES_KIND, 'favorite-podcasts', [...result.events, recent]);
      if (!event && !result.complete) return queryClient.getQueryData<PodcastFavorite[]>(queryKey) ?? [];
      return parsePodcastFavorites(event);
    },
  });
  return { ...query, data: query.data ?? [], isEnabled: !!user, hasReadRelays: !!readRelayKey, coverage, isPartial: !!coverage && !coverage.complete };
}

export function useIsPodcastFavorite(id: string) {
  const favorites = usePodcastFavorites();
  return favorites.data.some(item => item.id === id);
}

export function fountainShowFavorite(show: PodcastShow): PodcastFavorite {
  const feedGuid = show.feedGuid ?? fountainShowGuid(show.id);
  return {
    id: show.id,
    source: "fountain",
    title: show.title,
    publisher: show.publisher,
    image: show.image,
    feedUrl: show.feedUrl,
    feedGuid,
    identity: feedGuid ? `fountain:${feedGuid}` : undefined,
  };
}

function podcastShowIdentities(show: PodcastShow | PodcastFavorite): string[] {
  if (show.source === "nostr") return show.pubkey ? [`nostr:${show.pubkey}`] : [];
  if (show.source === "fountain") {
    const feedGuid = show.feedGuid ?? fountainShowGuid(show.id);
    return feedGuid ? [`fountain:${feedGuid}`] : [];
  }
  return show.feedUrl ? [show.feedUrl] : [];
}

export function findPodcastShowFavorite(show: PodcastShow, favorites: PodcastFavorite[]): PodcastFavorite | undefined {
  const identities = podcastShowIdentities(show);
  return favorites.find(favorite => !favorite.episode && (
    favorite.id === show.id ||
    identities.some(identity => podcastShowIdentities(favorite).includes(identity)) ||
    (!!show.pubkey && favorite.pubkey === show.pubkey) ||
    (!!show.feedGuid && favorite.feedGuid === show.feedGuid) ||
    (show.feedId !== undefined && favorite.feedId === show.feedId) ||
    (!!show.feedUrl && favorite.feedUrl === show.feedUrl)
  ));
}

export function usePodcastFavoriteActions() {
  const { toast } = useToast();
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();
  const readRelayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelays).join("|");
  const queryKey = [PODCAST_LIBRARY_QUERY_KEY, user?.pubkey ?? "", readRelayKey];

  const toggleFavorite = useMutation({
    mutationFn: async (input: { favorite: PodcastFavorite; saved: boolean }) => {
      if (!user) throw new Error("Log in to save podcasts");
      if (!readRelayKey) throw new Error("Enable a read relay to refresh your saved podcasts.");
      return withLibraryWrite(user.pubkey, PODCAST_FAVORITES_KIND, 'favorite-podcasts', async () => {
        const result = await readLibraryForWrite(nostr, readRelayKey.split('|'), user.pubkey, PODCAST_FAVORITES_KIND, 'favorite-podcasts');
        const existing = result.event;
        const current = parsePodcastFavorites(existing);
        const has = current.some(item => item.id === input.favorite.id);
        const next = input.saved
          ? (has ? current : [...current, input.favorite])
          : current.filter(item => item.id !== input.favorite.id);
        const tags: string[][] = existing?.tags.filter(([name, value]) => !(name === 'd' && value === 'favorite-podcasts') && name !== "p" && name !== "url" && name !== "ostrify" && name !== "ostrify-episode" && name !== "ostrify-show").map(tag => [...tag]) ?? [];
        for (const favorite of next) {
          if (favorite.source === "nostr" && favorite.pubkey) tags.push(["p", favorite.pubkey]);
          else if (favorite.source === "podcast-index" && favorite.feedUrl && !favorite.episode) tags.push(["url", favorite.feedUrl]);
          if (favorite.episode) tags.push(["ostrify-episode", favorite.id, favorite.title.slice(0, 300), favorite.publisher?.slice(0, 200) ?? "", sanitizeUrl(favorite.image) ?? "", favorite.feedId ? String(favorite.feedId) : "", favorite.episodeId ? String(favorite.episodeId) : "", favorite.source, sanitizeUrl(favorite.audioUrl) ?? "", favorite.showId ?? "", favorite.pubkey ?? "", favorite.duration ? String(favorite.duration) : "", favorite.createdAt ? String(favorite.createdAt) : "", favorite.mimeType ?? "", favorite.feedGuid ?? "", favorite.episodeGuid ?? ""]);
          else tags.push(["ostrify-show", favorite.id, favorite.title.slice(0, 300), favorite.publisher?.slice(0, 200) ?? "", favorite.image ?? "", favorite.identity ?? (favorite.source === "nostr" ? `nostr:${favorite.pubkey ?? ""}` : favorite.source === "fountain" ? `fountain:${favorite.feedGuid ?? ""}` : favorite.feedUrl ?? ""), favorite.feedId ? String(favorite.feedId) : ""]);
        }
        tags.unshift(["d", "favorite-podcasts"]);
        const created_at = await nextLibraryTimestamp(existing?.created_at);
        const event = await publish({ kind: PODCAST_FAVORITES_KIND, content: existing?.content ?? "", tags, created_at });
        rememberLibraryWrite(event, 'favorite-podcasts');
        const data = parsePodcastFavorites(event);
        queryClient.setQueryData(queryKey, data);
        const warning = libraryWriteWarning(result.partial);
        if (warning) toast({ title: 'Library sync may be incomplete', description: warning });
        return data;
      });
    },
    onError: error => toast({ title: 'Could not save podcast', description: error.message, variant: 'destructive' }),
  });

  return { toggleFavorite, isReady: !!user };
}

export function podcastIndexTrackUrl(trackId: string): string | undefined {
  const match = /^podcast-index:episode:id:(\d{1,12})$/.exec(trackId);
  return match ? `https://api.podcastindex.org/api/1.0/episodes/byid?id=${match[1]}` : undefined;
}

export function podcastIndexTrackId(url: string): string | undefined {
  const match = /^https:\/\/api\.podcastindex\.org\/api\/1\.0\/episodes\/byid\?id=(\d{1,12})$/.exec(url);
  return match ? `podcast-index:episode:id:${match[1]}` : undefined;
}

export async function fetchPodcastIndexEpisodes(episodeId: number, signal: AbortSignal, showTitle?: string): Promise<Track | null> {
  if (!Number.isInteger(episodeId) || episodeId < 1) return null;
  const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byid?id=${episodeId}`, { signal });
  if (!response.ok) throw podcastIndexError(response, "Loading saved podcast episode");
  const data: unknown = await response.json();
  if (!isRecord(data) || !isRecord(data.episode)) return null;
  const value = data.episode;
  const enclosure = sanitizeUrl(text(value.enclosureUrl));
  const title = text(value.title);
  if (!enclosure || !title) return null;
  const publishedAt = typeof value.datePublished === "number" && Number.isFinite(value.datePublished) ? value.datePublished : 0;
  const feedId = typeof value.feedId === 'number' && Number.isSafeInteger(value.feedId) && value.feedId > 0 && value.feedId <= 999999999999 ? value.feedId : undefined;
  let musicRelease: PodcastIndexMusicRelease | null = null;
  let feedLightning: string | undefined;
  let feedGuid: string | undefined;
  if (feedId) {
    try {
      const feedResponse = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byfeedid?id=${feedId}`, { signal });
      if (feedResponse.ok) {
        const feedData: unknown = await feedResponse.json();
        if (isRecord(feedData)) {
          musicRelease = parseMusicRelease(feedData.feed);
          const feed = isRecord(feedData.feed) ? feedData.feed : undefined;
          feedLightning = parsePodcastIndexLightningAddress(feed?.value);
          feedGuid = cleanPodcastGuid(text(feed?.podcastGuid));
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      // The episode can still play if its feed metadata is unavailable.
    }
  }
  return {
    id: `podcast-index:episode:id:${episodeId}`,
    source: "podcast-index",
    showId: !musicRelease && feedId ? `podcast-index:${feedId}` : undefined,
    podcastGuid: feedGuid,
    episodeGuid: cleanPodcastGuid(text(value.guid)),
    podcastIndexEpisodeId: episodeId,
    podcastIndexFeedId: musicRelease ? feedId : undefined,
    url: enclosure,
    title,
    transcriptUrl: sanitizeUrl(text(value.transcriptUrl)),
    artist: musicRelease?.artist ?? text(value.feedTitle) ?? text(showTitle),
    album: musicRelease?.title,
    image: sanitizeUrl(text(value.image)) ?? sanitizeUrl(text(value.feedImage)) ?? musicRelease?.image,
    lightningAddress: parsePodcastIndexLightningAddress(value.value) ?? feedLightning,
    pubkey: "",
    duration: typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration > 0 ? value.duration : undefined,
    kind: musicRelease ? "music" : "podcast",
    topics: [musicRelease ? "music" : "podcast"],
    createdAt: publishedAt,
  };
}

export function usePodcastIndexEpisodes(feedId: number | undefined, feedUrl?: string, showTitle?: string, enabled = true, lightningAddress?: string) {
  const hasFeed = enabled && ((feedId !== undefined && Number.isInteger(feedId) && feedId > 0) || !!feedUrl);
  const query = useQuery({
    queryKey: ["podcast-index", "episodes", feedId ?? feedUrl ?? "", showTitle ?? ""],
    enabled: hasFeed,
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }): Promise<Track[]> => {
      if (!feedId && !feedUrl) return [];
      const endpoint = feedId
        ? `${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${feedId}`
        : `${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedurl?url=${encodeURIComponent(feedUrl!)}`;
      const response = await fetch(endpoint, { signal });
      if (!response.ok) throw podcastIndexError(response, "Loading podcast episodes");
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.items)) throw new Error("Invalid Podcast Index episodes response");
      return data.items.map((value): Track | null => {
        if (!isRecord(value)) return null;
        const enclosure = sanitizeUrl(text(value.enclosureUrl));
        const title = text(value.title);
        if (!enclosure || !title) return null;
        const duration = typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration > 0 ? value.duration : undefined;
        const publishedAt = typeof value.datePublished === "number" && Number.isFinite(value.datePublished) ? value.datePublished : 0;
        return {
          id: `podcast-index:episode:id:${String(value.id ?? `${feedId ?? feedUrl}-${publishedAt}-${title}`)}`,
          source: "podcast-index",
          showId: feedId ? `podcast-index:${feedId}` : undefined,
          podcastGuid: cleanPodcastGuid(text(value.feedGuid) ?? text(value.podcastGuid)),
          episodeGuid: cleanPodcastGuid(text(value.guid)),
          podcastIndexEpisodeId: typeof value.id === "number" && Number.isInteger(value.id) ? value.id : undefined,
          url: enclosure,
          title,
          artist: text(value.feedTitle) ?? text(showTitle),
          image: sanitizeUrl(text(value.image) ?? text(value.feedImage)),
          lightningAddress: parsePodcastIndexLightningAddress(value.value),
          pubkey: "",
          duration,
          kind: "podcast",
          topics: ["podcast"],
          createdAt: publishedAt,
        };
      }).filter((track): track is Track => !!track).sort((a, b) => b.createdAt - a.createdAt);
    },
  });
  const feedLightning = useQuery({
    queryKey: ["podcast-index", "feed-id", feedId ?? 0],
    enabled: hasFeed && !!feedId && !lightningAddress,
    staleTime: 60 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }): Promise<string | undefined> => {
      if (!feedId) return undefined;
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byfeedid?id=${feedId}`, { signal });
      if (!response.ok) throw podcastIndexError(response, "Loading podcast details");
      const data: unknown = await response.json();
      if (!isRecord(data) || !isRecord(data.feed)) return undefined;
      return parsePodcastIndexLightningAddress(data.feed.value);
    },
  });
  const resolvedLightning = lightningAddress ?? feedLightning.data;
  const data = useMemo(
    () => query.data && resolvedLightning ? query.data.map(track => track.lightningAddress ? track : { ...track, lightningAddress: resolvedLightning }) : query.data,
    [query.data, resolvedLightning],
  );
  return { ...query, data };
}

export function usePodcastIndexFeed(feedUrl: string | undefined) {
  return useQuery({
    queryKey: ["podcast-index", "feed", feedUrl ?? ""],
    enabled: !!sanitizeUrl(feedUrl),
    staleTime: 60 * 60 * 1000,
    queryFn: async ({ signal }): Promise<PodcastShow | null> => {
      const safeFeedUrl = sanitizeUrl(feedUrl);
      if (!safeFeedUrl) return null;
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byfeedurl?url=${encodeURIComponent(safeFeedUrl)}`, { signal });
      if (!response.ok) throw podcastIndexError(response, "Loading podcast details");
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.feeds)) throw new Error("Invalid Podcast Index feed response");
      const value = data.feeds.find(isRecord);
      if (!value) return null;
      const id = typeof value.id === "number" && Number.isInteger(value.id) ? value.id : undefined;
      return {
        id: id ? `podcast-index:${id}` : `feed:${safeFeedUrl}`,
        feedId: id,
        feedUrl: sanitizeUrl(text(value.url)) ?? safeFeedUrl,
        title: text(value.title) ?? safeFeedUrl,
        publisher: text(value.author) ?? text(value.ownerName),
        image: sanitizeUrl(text(value.artwork) ?? text(value.image)),
        description: text(value.description),
        lightningAddress: parsePodcastIndexLightningAddress(value.value),
        source: "podcast-index",
        feedGuid: cleanPodcastGuid(text(value.podcastGuid)),
      };
    },
  });
}

export function usePodcastIndexSearch(term: string, enabled = true) {
  const normalized = term.trim();
  return useQuery({
    queryKey: ["podcast-index", "search", normalized],
    enabled: enabled && normalized.length >= 2,
    staleTime: 10 * 60 * 1000,
    queryFn: async ({ signal }) => {
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/search/byterm?q=${encodeURIComponent(normalized)}`, { signal });
      if (!response.ok) throw podcastIndexError(response, "Searching Podcast Index");
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.feeds)) throw new Error("Invalid Podcast Index search response");
      return data.feeds.map(parsePodcastIndexShow).filter((show): show is PodcastShow => !!show);
    },
  });
}

export function usePodcastIndexEpisodeSearch(term: string) {
  const normalized = term.trim();
  return useQuery({
    queryKey: ["podcast-index", "episode-search", normalized],
    enabled: normalized.length >= 2,
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }): Promise<Track[]> => {
      const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/search/byterm?q=${encodeURIComponent(normalized)}`, { signal });
      if (!response.ok) throw podcastIndexError(response, "Searching podcast episodes");
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.feeds)) throw new Error("Invalid Podcast Index search response");
      const terms = queryTerms(normalized);
      const feeds = data.feeds.filter((value): value is Record<string, unknown> => {
        if (!isRecord(value) || typeof value.id !== 'number' || !Number.isInteger(value.id)) return false;
        // Music feeds are releases; their tracks belong to the music search, not podcast episodes.
        if (feedMedium(value) === 'music') return false;
        const title = text(value.title) ?? '';
        const publisher = text(value.author) ?? text(value.ownerName) ?? '';
        return matchesQueryTerms(`${title} ${publisher}`, terms);
      }).slice(0, 3);
      const episodeLists = await Promise.all(feeds.map(async feed => {
        const feedId = feed.id as number;
        const episodesResponse = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/episodes/byfeedid?id=${feedId}`, { signal });
        if (!episodesResponse.ok) throw podcastIndexError(episodesResponse, 'Loading podcast search matches');
        const episodesData: unknown = await episodesResponse.json();
        if (!isRecord(episodesData) || !Array.isArray(episodesData.items)) return [] as Track[];
        return episodesData.items.flatMap((value): Track[] => {
          if (!isRecord(value)) return [];
          const enclosure = sanitizeUrl(text(value.enclosureUrl));
          const title = text(value.title);
          const id = typeof value.id === "number" && Number.isInteger(value.id) ? value.id : undefined;
          if (!enclosure || !title || !id || !matchesQueryTerms(`${title} ${text(value.feedTitle) ?? ''}`, terms)) return [];
          return [{
            id: `podcast-index:episode:id:${id}`,
            source: "podcast-index",
            podcastIndexEpisodeId: id,
            showId: `podcast-index:${feedId}`,
            podcastGuid: cleanPodcastGuid(text(feed.podcastGuid)),
            episodeGuid: cleanPodcastGuid(text(value.guid)),
            url: enclosure,
            title,
            artist: text(value.feedTitle) ?? text(feed.title),
            image: sanitizeUrl(text(value.image) ?? text(value.feedImage) ?? text(feed.image)),
            lightningAddress: parsePodcastIndexLightningAddress(value.value) ?? parsePodcastIndexLightningAddress(feed.value),
            pubkey: "",
            duration: typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration > 0 ? value.duration : undefined,
            kind: "podcast",
            topics: ["podcast"],
            createdAt: typeof value.datePublished === "number" && Number.isFinite(value.datePublished) ? value.datePublished : 0,
          }];
        });
      }));
      return episodeLists.flat().sort((a, b) => b.createdAt - a.createdAt);
    },
  });
}
