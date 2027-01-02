import { useNostr } from "@nostrify/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import { useCurrentUser } from "./useCurrentUser";
import { useAppContext } from "./useAppContext";
import { useLibraryPublish } from "./useNostrPublish";
import { wavlakeTrackId, wavlakeTrackUrl } from "./useWavlake";
import { fountainTrackId, fountainTrackUrl, podcastIndexTrackId, podcastIndexTrackUrl } from "./usePodcasts";
import { isOstrifyMusicPlaylist, isSupportedPlaylistTrackId, MUSIC_PLAYLIST_TOPIC, LIKED_TRACKS_IDENTIFIER, TUNESTR_FAVORITES_IDENTIFIER, OTHER_STREAMS_FAVORITES_IDENTIFIER, OTHER_STREAMS_FAVORITES_TITLE, PLAYLIST_VISIBILITY_TAG, playlistDisplayName, playlistTrackIds } from '@/lib/musicPlaylists';
import {
  COLLABORATOR_TAG,
  COLLAB_APPLIED_TAG,
  MAX_COLLABORATORS,
  collabPlaylistCoordinate,
  isPlaylistId,
  mergeCollaborativeTracks,
  parseCollabAppliedIds,
  parsePlaylistCollaborators,
  readPlaylistOps,
  type CollabOpEvent,
} from '@/lib/collabPlaylists';
import { pendingCollabOps } from '@/lib/collabPlaylistLive';
import { sendCollabPlaylistInvite } from '@/lib/collabInvite';
import { outboxRelaysForAuthors } from '@/lib/outboxRelays';
import { useToast } from './useToast';
import { queryLibraryEvents, withLibraryWrite, readLibraryForWrite, rememberLibraryWrite, newestLibraryEvent, saveLibraryCoverage, useLibraryCoverage, nextLibraryTimestamp, libraryWriteWarning } from '@/lib/libraryQuery';
import { parsePublicMusicPlaylist, readPlaylistVisibilityOverrides, rememberPlaylistVisibility } from '@/lib/publicMusicPlaylists';
import { getUserDataReadRelays } from '@/lib/appRelays';
import { homeSessionQueryKey } from '@/lib/homeSession';
import type { PublicMusicPlaylistInfiniteData } from '@/hooks/usePublicMusicPlaylists';

import { SAVED_PLAYLIST_PREFIX } from '@/lib/savedPlaylists';

export const LIKED_SONGS_ID = LIKED_TRACKS_IDENTIFIER;
/** Re-exported for playlists and the queue panel. */
export { isSupportedPlaylistTrackId };

const HEX64 = /^[0-9a-f]{64}$/i;

const PLAYLIST_KIND = 30003; // NIP-51 bookmark set
const PLAYLIST_DELETION_STORAGE_PREFIX = 'nostr:deleted-playlists:v1:';

type PlaylistDeletionTombstones = Record<string, number>;

function playlistCoordinate(pubkey: string, id: string): string {
  return `30003:${pubkey}:${id}`;
}

function readPlaylistDeletionTombstones(pubkey: string): PlaylistDeletionTombstones {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(`${PLAYLIST_DELETION_STORAGE_PREFIX}${pubkey}`) ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([coordinate, timestamp]) =>
      coordinate.startsWith(`30003:${pubkey}:`) && typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0,
    ));
  } catch {
    return {};
  }
}

export function rememberPlaylistDeletion(pubkey: string, id: string, timestamp: number): void {
  const tombstones = readPlaylistDeletionTombstones(pubkey);
  tombstones[playlistCoordinate(pubkey, id)] = Math.max(timestamp, tombstones[playlistCoordinate(pubkey, id)] ?? 0);
  try {
    localStorage.setItem(`${PLAYLIST_DELETION_STORAGE_PREFIX}${pubkey}`, JSON.stringify(tombstones));
  } catch {
    // The signed NIP-09 deletion event remains authoritative when local storage is unavailable.
  }
}

export interface Playlist {
  id: string; // d-tag
  title: string;
  description?: string;
  image?: string;
  /** Stable event or external catalog ids for tracks in this playlist. */
  trackIds: string[];
  event: NostrEvent;
  isLiked: boolean;
  isTunestrFavorites: boolean;
  /** Saved NIP-53 streams from hosts other than TuneStr. */
  isOtherStreamsFavorites: boolean;
  /** Whether this playlist appears in Ostrify's public playlist discovery. */
  isListed: boolean;
  /** Approved collaborators (pubkeys) who can add, remove, and reorder tracks. */
  collaborators: string[];
  /** Collaborator operation ids already folded into this playlist snapshot. */
  collabAppliedOpIds: string[];
  /** Collaborator operation ids shown on top of this snapshot but not folded into it yet. */
  pendingOpIds: string[];
  /** Operation events behind pendingOpIds that are not folded into the snapshot yet. */
  collabPendingOps?: CollabOpEvent[];
}

function parsePlaylist(event: NostrEvent): Playlist | null {
  const d = event.tags.find(([n]) => n === "d")?.[1];
  if (!d) return null;
  return {
    id: d,
    title: playlistDisplayName(d, event.tags.find(([n]) => n === "title")?.[1]) || (d === LIKED_SONGS_ID ? "Liked Songs" : "Untitled Playlist"),
    description: event.tags.find(([n]) => n === "description")?.[1],
    image: event.tags.find(([n]) => n === "image")?.[1],
    trackIds: playlistTrackIds(event),
    event,
    isLiked: d === LIKED_SONGS_ID,
    isTunestrFavorites: d === TUNESTR_FAVORITES_IDENTIFIER,
    isOtherStreamsFavorites: d === OTHER_STREAMS_FAVORITES_IDENTIFIER,
    isListed: d !== LIKED_SONGS_ID && d !== TUNESTR_FAVORITES_IDENTIFIER && d !== OTHER_STREAMS_FAVORITES_IDENTIFIER && !event.tags.some(([name, value]) => name === PLAYLIST_VISIBILITY_TAG && value === 'private'),
    collaborators: parsePlaylistCollaborators(event),
    collabAppliedOpIds: parseCollabAppliedIds(event),
    pendingOpIds: [],
  };
}

/** Fetch all of the current user's playlists (kind 30003 bookmark sets). */
export function usePlaylists(enabled = true, sessionScope?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const readRelayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelays).join("|");
  const queryKey = homeSessionQueryKey(
    sessionScope ? `${sessionScope}:${user?.pubkey ?? 'public'}` : undefined,
    ["playlists", user?.pubkey ?? "", readRelayKey],
  );

  const coverage = useLibraryCoverage(queryKey);
  const query = useQuery<Playlist[]>({
    queryKey,
    enabled: enabled && !!user && !!readRelayKey,
    select: (playlists: Playlist[]) => {
      if (!user) return playlists;
      const tombstones = readPlaylistDeletionTombstones(user.pubkey);
      return playlists.filter(playlist => {
        const deletedAt = tombstones[playlistCoordinate(user.pubkey, playlist.id)];
        return deletedAt === undefined || playlist.event.created_at > deletedAt;
      });
    },
    staleTime: sessionScope ? Infinity : 0,
    refetchOnMount: sessionScope ? false : "always",
    refetchOnWindowFocus: false,
    placeholderData: (previousData: Playlist[] | undefined, previousQuery) => {
      const playlistKeyIndex = previousQuery?.queryKey.findIndex(key => key === 'playlists') ?? -1;
      if (playlistKeyIndex < 0 || previousQuery?.queryKey[playlistKeyIndex + 1] !== (user?.pubkey ?? '') || !user) return undefined;
      const tombstones = readPlaylistDeletionTombstones(user.pubkey);
      return previousData?.filter(playlist => {
        const deletedAt = tombstones[playlistCoordinate(user.pubkey, playlist.id)];
        return deletedAt === undefined || playlist.event.created_at > deletedAt;
      });
    },
    queryFn: async (c) => {
      if (!user) return [] as Playlist[];
      if (!readRelayKey) return [] as Playlist[];
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(8000)]);
      const result = await queryLibraryEvents(
        nostr,
        readRelayKey.split("|"),
        [
          { kinds: [PLAYLIST_KIND], authors: [user.pubkey], limit: 100 },
          { kinds: [5], authors: [user.pubkey], limit: 200 },
        ],
        signal,
        // Liked songs must reflect the newest revision on any read relay, so wait for every
        // read relay (up to the library read deadline) instead of stopping after the first answers.
        { waitForAll: true },
      );
      saveLibraryCoverage(queryClient, queryKey, result);
      const tombstones = readPlaylistDeletionTombstones(user.pubkey);
      const deletionEvents = result.events.filter(event => event.kind === 5 && event.pubkey === user.pubkey);
      const cache = new Map((queryClient.getQueryData<Playlist[]>(queryKey) ?? []).map(playlist => [playlist.id, playlist]));
      for (const deletion of deletionEvents) {
        for (const [name, value] of deletion.tags) {
          if (name === 'a' && value.startsWith(`30003:${user.pubkey}:`)) {
            const id = value.slice(`30003:${user.pubkey}:`.length);
            const coordinate = playlistCoordinate(user.pubkey, id);
            if (id && (!tombstones[coordinate] || deletion.created_at > tombstones[coordinate])) {
              tombstones[coordinate] = deletion.created_at;
              rememberPlaylistDeletion(user.pubkey, id, deletion.created_at);
            }
          }
          if (name === 'd' && value && deletion.tags.some(([tagName, coordinate]) => tagName === 'a' && coordinate === `30003:${user.pubkey}:${value}`)) {
            const coordinate = playlistCoordinate(user.pubkey, value);
            if (!tombstones[coordinate] || deletion.created_at > tombstones[coordinate]) {
              tombstones[coordinate] = deletion.created_at;
              rememberPlaylistDeletion(user.pubkey, value, deletion.created_at);
            }
          }
        }
      }
      const relayEvents = result.events.filter(event => event.pubkey === user.pubkey && event.kind === PLAYLIST_KIND && isOstrifyMusicPlaylist(event));
      const newerRelayEvents = new Map<string, NostrEvent>();
      for (const event of relayEvents) {
        const id = event.tags.find(([name]) => name === 'd')?.[1];
        if (!id) continue;
        const cachedEvent = cache.get(id)?.event;
        const current = newerRelayEvents.get(id);
        const newest = newestLibraryEvent([event, current, cachedEvent].filter((candidate): candidate is NostrEvent => !!candidate));
        if (newest) newerRelayEvents.set(id, newest);
      }
      for (const [id, cached] of cache) {
        if (!newerRelayEvents.has(id)) newerRelayEvents.set(id, cached.event);
      }
      const playlists = [...newerRelayEvents.values()].filter(event => {
        const id = event.tags.find(([name]) => name === 'd')?.[1];
        if (!id) return false;
        const deletedAt = tombstones[playlistCoordinate(user.pubkey, id)];
        return deletedAt === undefined || event.created_at > deletedAt;
      }).map(parsePlaylist).filter((playlist): playlist is Playlist => playlist !== null)
        // Saved references to other owners' playlists are listed by useSavedPlaylists, not here.
        .filter(playlist => !playlist.id.startsWith(SAVED_PLAYLIST_PREFIX));
      const visiblePlaylists = new Map(playlists.map(playlist => [playlist.id, playlist]));
      if (!result.complete) {
        for (const [id, cached] of cache) {
          const deletedAt = tombstones[playlistCoordinate(user.pubkey, id)];
          if (!visiblePlaylists.has(id) && (deletedAt === undefined || cached.event.created_at > deletedAt)) visiblePlaylists.set(id, cached);
        }
      }
      const finalPlaylists = [...visiblePlaylists.values()];
      // Keep the built-in collections at the top, then show newest playlists.
      finalPlaylists.sort((a, b) => {
        if (a.isLiked) return -1;
        if (b.isLiked) return 1;
        if (a.isTunestrFavorites) return -1;
        if (b.isTunestrFavorites) return 1;
        if (a.isOtherStreamsFavorites) return -1;
        if (b.isOtherStreamsFavorites) return 1;
        return b.event.created_at - a.event.created_at;
      });
      // Collaborative playlists show collaborator changes that the owner has not folded into the
      // snapshot yet. Every Ostrify client applies the same operations in the same order.
      const collabPlaylists = finalPlaylists.filter(playlist => playlist.collaborators.length > 0);
      if (collabPlaylists.length === 0) return finalPlaylists;
      try {
        const readRelays = readRelayKey.split('|');
        const appWriteRelays = config.relayMetadata.relays.filter(relay => relay.write).map(relay => relay.url);
        const collaborators = [...new Set(collabPlaylists.flatMap(playlist => playlist.collaborators))];
        const collaboratorOutbox = await outboxRelaysForAuthors(nostr, readRelays, collaborators, AbortSignal.timeout(6_000)).catch(() => [] as string[]);
        const relays = [...new Set([...readRelays, ...appWriteRelays, ...collaboratorOutbox])];
        const coordinates = collabPlaylists.map(playlist => collabPlaylistCoordinate(user.pubkey, playlist.id));
        const ops = await readPlaylistOps(nostr, relays, coordinates, collaborators, AbortSignal.any([c.signal, AbortSignal.timeout(8_000)])).catch(() => [] as CollabOpEvent[]);
        return finalPlaylists.map(playlist => {
          if (playlist.collaborators.length === 0) return playlist;
          const coordinate = collabPlaylistCoordinate(user.pubkey, playlist.id);
          const merged = mergeCollaborativeTracks(playlist.trackIds, playlist.collabAppliedOpIds, coordinate, playlist.collaborators, ops);
          return {
            ...playlist,
            trackIds: merged.trackIds,
            pendingOpIds: merged.appliedIds.filter(id => !playlist.collabAppliedOpIds.includes(id)),
            collabPendingOps: pendingCollabOps(ops, coordinate, playlist.collaborators, playlist.collabAppliedOpIds),
          };
        });
      } catch {
        return finalPlaylists;
      }
    },
  });
  return { ...query, coverage, hasReadRelays: !!readRelayKey, isPartial: !!coverage && !coverage.complete };
}

/** Fetch a single playlist by its d-tag for the current user. */
export function usePlaylist(id: string | undefined, enabled = true) {
  const { data: playlists, ...rest } = usePlaylists(enabled);
  return {
    ...rest,
    data: playlists?.find((p) => p.id === id),
  };
}

/** NIP-25 reaction, and the NIP-09 request that withdraws it when a like is undone. */
const REACTION_KIND = 7;
const DELETION_KIND = 5;
const ADDRESS_TRACK_ID = /^(\d+):([0-9a-f]{64}):(.+)$/i;
const HEX_EVENT_ID = /^[0-9a-f]{64}$/i;

/** The Nostr event a liked item points at, when it is one that a reaction can reference. */
interface ReactionTarget {
  kind: number;
  pubkey: string;
  identifier?: string;
  /** Present when the item was identified by event id rather than by address. */
  eventId?: string;
}

/** Author and kind of an event id, kept for the session so a track is looked up once. */
const reactionTargets = new Map<string, ReactionTarget>();

/**
 * Find what a liked track id refers to. Addressable ids (`kind:pubkey:identifier`) carry everything
 * needed. A plain event id needs one relay read to learn its author and kind, which the reaction tags
 * require. External catalog ids (Wavlake, Fountain, Podcast Index, plain URLs) are not Nostr events, so
 * they get no reaction.
 */
async function resolveReactionTarget(
  nostr: ReturnType<typeof useNostr>['nostr'],
  trackId: string,
): Promise<ReactionTarget | undefined> {
  const address = ADDRESS_TRACK_ID.exec(trackId);
  if (address) {
    const kind = Number(address[1]);
    if (!Number.isInteger(kind) || kind < 30000 || kind >= 40000) return undefined;
    return { kind, pubkey: address[2].toLowerCase(), identifier: address[3] };
  }
  if (!HEX_EVENT_ID.test(trackId)) return undefined;
  const id = trackId.toLowerCase();
  const cached = reactionTargets.get(id);
  if (cached) return cached;
  try {
    const [event] = await nostr.query([{ ids: [id], limit: 1 }], { signal: AbortSignal.timeout(6_000) });
    if (!event || event.id !== id) return undefined;
    const target: ReactionTarget = {
      kind: event.kind,
      pubkey: event.pubkey,
      identifier: event.tags.find(([name]) => name === 'd')?.[1],
      eventId: id,
    };
    reactionTargets.set(id, target);
    return target;
  } catch {
    // The reaction is skipped rather than failing the like, which is saved either way.
    return undefined;
  }
}

/** Tags for a like reaction. artistStats counts a reaction by event id or by address, so both are given. */
function reactionTags(target: ReactionTarget): string[][] {
  const coordinate = `${target.kind}:${target.pubkey}:${target.identifier ?? ''}`;
  const addressable = target.kind >= 30000 && target.kind < 40000 && target.identifier !== undefined;
  const tags: string[][] = [['p', target.pubkey], ['k', String(target.kind)]];
  if (target.eventId) {
    tags.push(['e', target.eventId]);
    if (addressable) tags.push(['a', coordinate]);
  } else {
    tags.push(['a', coordinate]);
  }
  return tags;
}

/** React to a liked track, so the artist's public stats count the like as engagement. */
export async function publishReaction(
  nostr: ReturnType<typeof useNostr>['nostr'],
  publish: (template: { kind: number; content: string; tags: string[][] }) => Promise<NostrEvent>,
  trackId: string,
): Promise<NostrEvent | undefined> {
  const target = await resolveReactionTarget(nostr, trackId);
  if (!target) return undefined;
  return publish({ kind: REACTION_KIND, content: '+', tags: reactionTags(target) });
}

/**
 * Withdraw this account's reactions to a track when a like is undone, so the artist's counts fall back
 * instead of keeping a reaction the listener removed.
 */
async function withdrawReaction(
  nostr: ReturnType<typeof useNostr>['nostr'],
  publish: (template: { kind: number; content: string; tags: string[][] }) => Promise<NostrEvent>,
  userPubkey: string,
  trackId: string,
): Promise<void> {
  const target = await resolveReactionTarget(nostr, trackId);
  if (!target) return;
  const filter = target.eventId
    ? { '#e': [target.eventId] }
    : { '#a': [`${target.kind}:${target.pubkey}:${target.identifier ?? ''}`] };
  try {
    const reactions = await nostr.query(
      [{ kinds: [REACTION_KIND], authors: [userPubkey], ...filter, limit: 50 }],
      { signal: AbortSignal.timeout(6_000) },
    );
    if (reactions.length === 0) return;
    await publish({
      kind: DELETION_KIND,
      content: '',
      tags: [...new Set(reactions.map(reaction => reaction.id))].map(id => ['e', id]),
    });
  } catch {
    // The like is already removed from the library; a reaction that cannot be recalled is reported by
    // the artist's stats, not by a failed unlike here.
  }
}

function buildPlaylistEvent(
  playlist: Partial<Playlist> & { id: string; title: string; trackIds: string[]; isListed?: boolean; collaborators?: string[] },
): { kind: number; content: string; tags: string[][] } {
  const existing = playlist.event;
  const existingCollaborators = new Set(existing ? parsePlaylistCollaborators(existing) : []);
  const collaborators = [...new Set((playlist.collaborators ?? [...existingCollaborators])
    .map(pubkey => pubkey.toLowerCase())
    .filter(pubkey => HEX64.test(pubkey)))];
  const tags: string[][] = existing ? existing.tags.filter(([name, value]) =>
    !['d', 'title', 'description', 'image', PLAYLIST_VISIBILITY_TAG].includes(name)
    && name !== COLLABORATOR_TAG
    && !(name === 'p' && !!value && existingCollaborators.has(value.toLowerCase()))
    && !(name === 'e' && !!value) && !(name === 'i' && !!value && (!!wavlakeTrackId(value) || !!fountainTrackId(value) || !!podcastIndexTrackId(value))) && !(name === 'a' && !!value && /^(31337|36787|32123|30440|30311):[0-9a-f]{64}:.+$/i.test(value))
  ).map((tag) => [...tag]) : [];
  tags.unshift(["d", playlist.id], ["title", playlist.title]);
  if (!tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
  if (playlist.id !== LIKED_SONGS_ID) tags.push([PLAYLIST_VISIBILITY_TAG, playlist.isListed === false ? 'private' : 'public']);
  if (playlist.description) tags.push(["description", playlist.description]);
  if (playlist.image) tags.push(["image", playlist.image]);
  for (const id of playlist.trackIds) {
    const url = wavlakeTrackUrl(id) ?? fountainTrackUrl(id) ?? podcastIndexTrackUrl(id);
    const address = /^(31337|36787|32123|30440|30311):([0-9a-f]{64}):(.+)$/i.exec(id);
    const previous = existing?.tags.find(([name, value]) => url
      ? name === 'i' && value === url
      : address
        ? name === 'a' && value.toLowerCase() === id.toLowerCase()
        : name === 'e' && value.toLowerCase() === id.toLowerCase());
    if (previous) tags.push([...previous]);
    else if (url) tags.push(['i', url]);
    else if (address) tags.push(['a', id]);
    else if (/^[0-9a-f]{64}$/i.test(id)) tags.push(['e', id]);
  }
  // Collaborator tags come from the requested list, so removing someone drops both tags.
  for (const pubkey of collaborators) {
    tags.push(['p', pubkey]);
    tags.push([COLLABORATOR_TAG, pubkey]);
  }
  return { kind: PLAYLIST_KIND, content: existing?.content ?? "", tags };
}

/** Mutations for creating / updating playlists and toggling likes. */
export function usePlaylistActions() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { mutateAsync: publish } = useLibraryPublish();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['playlists'] });
  };

  const publishPlaylist = async (template: { kind: number; content: string; tags: string[][] }, previousCreatedAt = 0) => {
    if (!user) throw new Error('User is not logged in');
    const readRelayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelays).join('|');
    const cacheKey = ['playlists', user.pubkey, readRelayKey];
    const cachedPlaylists = queryClient.getQueryData<Playlist[]>(cacheKey);
    const id = template.tags.find(([name]) => name === 'd')?.[1];
    const previousPlaylist = id ? cachedPlaylists?.find(playlist => playlist.id === id) : undefined;
    const visibilityOverride = id ? readPlaylistVisibilityOverrides(user.pubkey)[`30003:${user.pubkey}:${id}`] : undefined;
    const previousTimestamp = Math.max(previousCreatedAt, previousPlaylist?.event.created_at ?? 0, visibilityOverride?.event.created_at ?? 0);
    const created_at = await nextLibraryTimestamp(previousTimestamp);
    const event = await publish({ ...template, created_at });
    rememberLibraryWrite(event, id ?? '');
    await queryClient.cancelQueries({ queryKey: ['ostrify-public-playlists'] });
    const playlist = parsePlaylist(event);
    if (playlist) {
      queryClient.setQueryData<Playlist[]>(cacheKey, current => [playlist, ...(current ?? []).filter(item => item.id !== playlist.id)]);
      queryClient.setQueriesData<Playlist[]>(
        { queryKey: ['playlists'], predicate: query => query.queryKey[0] === 'playlists' && query.queryKey[1] === user.pubkey },
        current => current ? [playlist, ...current.filter(item => item.id !== playlist.id)] : current,
      );
      if (!playlist.isLiked) rememberPlaylistVisibility(user.pubkey, playlist.id, { isListed: playlist.isListed, event });
      const discoveryKey = ['ostrify-public-playlists', readRelayKey, user.pubkey];
      // `usePublicMusicPlaylists` caches an infinite query ({ pages, pageParams }) under this key.
      // Only update that shape; writing a flat object here breaks the observer on the next render.
      queryClient.setQueryData<PublicMusicPlaylistInfiniteData | undefined>(discoveryKey, current => {
        if (!current?.pages?.length) return current;
        const discovered = parsePublicMusicPlaylist(event);
        const key = `${user.pubkey}:${playlist.id}`;
        const [first, ...rest] = current.pages;
        const playlists = (first.playlists ?? []).filter(item => `${item.pubkey}:${item.id}` !== key);
        if (discovered) playlists.unshift(discovered);
        playlists.sort((left, right) => right.createdAt - left.createdAt);
        return { ...current, pages: [{ ...first, playlists: playlists.slice(0, 100) }, ...rest] };
      });
    }
    return event;
  };

  /**
   * Apply collaborator changes that are not folded into the owner's snapshot yet, so an owner
   * edit starts from the playlist everyone else sees. Returns the merged playlist and the
   * operation ids the next snapshot should mark as applied.
   */
  const foldPendingOps = async (existing: Playlist, relays: string[]): Promise<{ playlist: Playlist; foldIds: string[] }> => {
    if (existing.collaborators.length === 0 || !user) return { playlist: existing, foldIds: [] };
    const coordinate = collabPlaylistCoordinate(user.pubkey, existing.id);
    try {
      const appWriteRelays = config.relayMetadata.relays.filter(relay => relay.write).map(relay => relay.url);
      const outbox = await outboxRelaysForAuthors(nostr, relays, existing.collaborators, AbortSignal.timeout(6_000)).catch(() => [] as string[]);
      const ops = await readPlaylistOps(
        nostr,
        [...new Set([...relays, ...appWriteRelays, ...outbox])],
        [coordinate],
        existing.collaborators,
        AbortSignal.timeout(8_000),
      ).catch(() => [] as CollabOpEvent[]);
      const merged = mergeCollaborativeTracks(existing.trackIds, existing.collabAppliedOpIds, coordinate, existing.collaborators, ops);
      return {
        playlist: { ...existing, trackIds: merged.trackIds },
        foldIds: merged.appliedIds.filter(id => !existing.collabAppliedOpIds.includes(id)),
      };
    } catch {
      return { playlist: existing, foldIds: [] };
    }
  };

  /** Publish a playlist template, recording the collaborator operations folded into this revision. */
  const publishPlaylistTemplate = async (
    template: { kind: number; content: string; tags: string[][] },
    existing: Playlist | undefined,
    foldIds: string[],
  ) => {
    for (const opId of foldIds) {
      if (HEX64.test(opId) && !template.tags.some(([name, value]) => name === COLLAB_APPLIED_TAG && value === opId)) {
        template.tags.push([COLLAB_APPLIED_TAG, opId]);
      }
    }
    return publishPlaylist(template, existing?.event.created_at ?? 0);
  };

  async function withPlaylistWrite<T>(id: string, action: (existing: Playlist | undefined, foldIds: string[]) => Promise<T>): Promise<T> {
    if (!user) throw new Error('Log in to change your library.');
    return withLibraryWrite(user.pubkey, PLAYLIST_KIND, id, async () => {
      const relays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user.pubkey, config.excludedUserRelays);
      const cached = queryClient.getQueryData<Playlist[]>(['playlists', user.pubkey, relays.join('|')])?.find(item => item.id === id);
      const result = await readLibraryForWrite(nostr, relays, user.pubkey, PLAYLIST_KIND, id, cached?.event);
      const deletedAt = readPlaylistDeletionTombstones(user.pubkey)[playlistCoordinate(user.pubkey, id)];
      const parsedExisting = result.event && (deletedAt === undefined || result.event.created_at > deletedAt) ? parsePlaylist(result.event) ?? undefined : undefined;
      const folded = parsedExisting ? await foldPendingOps(parsedExisting, relays) : { playlist: undefined, foldIds: [] as string[] };
      const value = await action(folded.playlist, folded.foldIds);
      const warning = libraryWriteWarning(result.partial);
      if (warning) toast({ title: 'Library sync may be incomplete', description: warning });
      return value;
    });
  }

  const createPlaylist = useMutation({
    mutationFn: async (input: { title: string; description?: string; image?: string; id?: string; isListed?: boolean; trackIds?: string[] }) => {
      const id = input.id ?? `playlist-${crypto.randomUUID().slice(0, 8)}`;
      return withPlaylistWrite(id, async existing => {
        if (existing) throw new Error('A playlist with this identifier already exists. Refresh and try again.');
        const trackIds = [...new Set(input.trackIds ?? [])].filter(isSupportedPlaylistTrackId);
        const event = buildPlaylistEvent({ id, title: input.title, description: input.description, image: input.image, trackIds, isListed: input.isListed });
        if (!event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) event.tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
        await publishPlaylist(event);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
        return id;
      });
    },
    onSuccess: invalidate,
  });

  const updatePlaylist = useMutation({
    mutationFn: async (input: { id: string; title: string; description?: string; image?: string; isListed?: boolean; expectedEventId?: string }) => {
      return withPlaylistWrite(input.id, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded, so the edit was not published. Please retry.');
        if (input.expectedEventId && existing.event.id !== input.expectedEventId) {
          void queryClient.invalidateQueries({ queryKey: ['playlists'] });
          throw new Error('This playlist changed elsewhere. Refresh it before editing.');
        }
        const playlist = {
          event: existing.event,
          id: input.id,
          title: input.title,
          description: input.description,
          image: input.image,
          trackIds: existing.trackIds,
          isListed: input.isListed ?? existing.isListed,
        };
        const event = buildPlaylistEvent(playlist);
        if (!event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) event.tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
      });
    },
    onSuccess: invalidate,
  });

  const addToPlaylist = useMutation({
    mutationFn: async (input: { playlistId: string; trackId: string }) => {
      return withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded, so the edit was not published. Please retry.');
        const trackIds = existing.trackIds;
        if (trackIds.includes(input.trackId)) return;
        const playlist = {
          event: existing.event,
          id: input.playlistId,
          title: existing.title,
          description: existing?.description,
          image: existing?.image,
          trackIds: [...trackIds, input.trackId],
          isListed: existing.isListed,
        };
        const event = buildPlaylistEvent(playlist);
        if (!event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) event.tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
      });
    },
    onSuccess: invalidate,
  });

  const addTracksToPlaylist = useMutation({
    mutationFn: async (input: { playlistId: string; trackIds: string[] }) => {
      return withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded, so the edit was not published. Please retry.');
        const uniqueTrackIds = [...new Set(input.trackIds)];
        const supportedTrackIds = uniqueTrackIds.filter(isSupportedPlaylistTrackId);
        const unsupportedCount = uniqueTrackIds.length - supportedTrackIds.length;
        const trackIds = [...existing.trackIds];
        const knownIds = new Set(trackIds);
        for (const trackId of supportedTrackIds) {
          if (knownIds.has(trackId)) continue;
          knownIds.add(trackId);
          trackIds.push(trackId);
        }
        const addedCount = trackIds.length - existing.trackIds.length;
        const alreadyPresentCount = supportedTrackIds.length - addedCount;
        if (addedCount === 0) return { addedCount, unsupportedCount, alreadyPresentCount };
        const event = buildPlaylistEvent({
          event: existing.event,
          id: existing.id,
          title: existing.title,
          description: existing.description,
          image: existing.image,
          trackIds,
          isListed: existing.isListed,
        });
        if (!event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) event.tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
        return { addedCount, unsupportedCount, alreadyPresentCount };
      });
    },
    onSuccess: invalidate,
  });

  const reorderPlaylist = useMutation({
    mutationFn: async (input: { playlistId: string; trackIds: string[]; expectedEventId?: string }) => {
      return withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded, so the reorder was not published. Please retry.');
        if ((input.expectedEventId && existing.event.id !== input.expectedEventId) || input.trackIds.length !== existing.trackIds.length || input.trackIds.some(id => !existing.trackIds.includes(id))) {
          void queryClient.invalidateQueries({ queryKey: ['playlists'] });
          throw new Error('This playlist changed elsewhere. Refresh it before reordering so no tracks are lost.');
        }
        const event = buildPlaylistEvent({
          event: existing.event,
          id: input.playlistId,
          title: existing.title,
          description: existing.description,
          image: existing.image,
          trackIds: input.trackIds,
          isListed: existing.isListed,
        });
        if (!event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) event.tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
      });
    },
    onSuccess: invalidate,
  });

  const removeFromPlaylist = useMutation({
    mutationFn: async (input: { playlistId: string; trackId: string }) => {
      return withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded. Refresh and try again.');
        const playlist = {
          event: existing.event,
          id: input.playlistId,
          title: existing.title,
          description: existing.description,
          image: existing.image,
          trackIds: existing.trackIds.filter((t) => t !== input.trackId),
          isListed: existing.isListed,
        };
        const event = buildPlaylistEvent(playlist);
        if (!event.tags.some(([name, value]) => name === 't' && value === MUSIC_PLAYLIST_TOPIC)) event.tags.push(['t', MUSIC_PLAYLIST_TOPIC]);
        await publishPlaylistTemplate(event, existing, foldIds);
      });
    },
    onSuccess: invalidate,
  });

  const toggleLike = useMutation({
    mutationFn: async (input: { trackId: string; liked: boolean; playlistId?: string; title?: string }) => {
      const playlistId = input.playlistId ?? LIKED_SONGS_ID;
      const title = input.title ?? (playlistId === TUNESTR_FAVORITES_IDENTIFIER ? 'TuneStr Recordings' : playlistId === OTHER_STREAMS_FAVORITES_IDENTIFIER ? OTHER_STREAMS_FAVORITES_TITLE : 'Liked Songs');
      return withPlaylistWrite(playlistId, async existing => {
        const trackIds = existing?.trackIds ?? [];
        const has = trackIds.includes(input.trackId);
        let next = trackIds;
        if (input.liked && !has) next = [...trackIds, input.trackId];
        else if (!input.liked && has) next = trackIds.filter((t) => t !== input.trackId);
        else return;
        await publishPlaylist(
          (() => {
            const event = buildPlaylistEvent({
              event: existing?.event,
              id: playlistId,
              title,
              description: existing?.description ?? (playlistId === TUNESTR_FAVORITES_IDENTIFIER ? 'Your saved TuneStr recordings' : playlistId === OTHER_STREAMS_FAVORITES_IDENTIFIER ? 'Your saved streams from other hosts' : 'Your favorite tracks on Nostr'),
              trackIds: next,
              isListed: false,
            });
            if (playlistId === LIKED_SONGS_ID) event.tags = event.tags.filter(([name, value]) => name !== 't' || value !== MUSIC_PLAYLIST_TOPIC);
            return event;
          })(),
          existing?.event.created_at ?? 0,
        );
        // The like is saved. A public reaction lets the artist's stats count it; it is published after the
        // library write so a signer or relay problem here never undoes the like itself.
        if (!user) return;
        try {
          if (input.liked) await publishReaction(nostr, publish, input.trackId);
          else await withdrawReaction(nostr, publish, user.pubkey, input.trackId);
        } catch {
          // The like stands either way.
        }
      });
    },
    onSuccess: invalidate,
  });

  const deletePlaylist = useMutation({
    mutationFn: async (input: { id: string; expectedEventId: string }) => withPlaylistWrite(input.id, async existing => {
      if (!user || !existing) throw new Error('Playlist could not be loaded. Refresh and try again.');
      if (existing.event.id !== input.expectedEventId) {
        void queryClient.invalidateQueries({ queryKey: ['playlists'] });
        throw new Error('This playlist changed elsewhere. Refresh it before deleting.');
      }
      const created_at = await nextLibraryTimestamp(existing.event.created_at);
      const deletion = await publish({ kind: 5, content: 'Deleted playlist', created_at, tags: [['a', playlistCoordinate(user.pubkey, input.id)], ['e', existing.event.id]] });
      rememberPlaylistDeletion(user.pubkey, input.id, deletion.created_at);
      queryClient.setQueriesData<Playlist[]>({ queryKey: ['playlists'] }, current => current?.filter(item => item.id !== input.id));
      void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
    }),
    onSuccess: invalidate,
  });

  /**
   * Invite people to edit a playlist together. The owner republishes the playlist with the new
   * collaborators and sends each new person a NIP-17 invite with a link to it.
   */
  const inviteCollaborators = useMutation({
    mutationFn: async (input: { playlistId: string; pubkeys: string[] }) => {
      if (!user) throw new Error('Log in to invite collaborators.');
      const requested = [...new Set(input.pubkeys.map(pubkey => pubkey.toLowerCase()).filter(pubkey => HEX64.test(pubkey) && pubkey !== user.pubkey))];
      if (requested.length === 0) throw new Error('Choose at least one person to invite.');
      let added: string[] = [];
      let playlistTitle = '';
      await withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded, so no invite was sent. Please retry.');
        if (existing.isLiked || existing.isTunestrFavorites || existing.isOtherStreamsFavorites) throw new Error('Liked Songs and saved collections cannot be shared.');
        if (!isPlaylistId(input.playlistId)) throw new Error('This playlist cannot be shared.');
        const current = new Set(existing.collaborators);
        added = requested.filter(pubkey => !current.has(pubkey));
        if (added.length === 0) throw new Error('Those people are already collaborators.');
        if (current.size + added.length > MAX_COLLABORATORS) throw new Error(`A playlist can have up to ${MAX_COLLABORATORS} collaborators.`);
        const collaborators = [...existing.collaborators, ...added];
        // Collaborative playlists are public, so the public playlist page resolves for everyone.
        const event = buildPlaylistEvent({ ...existing, collaborators, isListed: true });
        playlistTitle = existing.title;
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
      });
      const failures: { pubkey: string; reason: string }[] = [];
      for (const pubkey of added) {
        try {
          await sendCollabPlaylistInvite({ signer: user.signer, nostr, senderPubkey: user.pubkey, recipient: pubkey, playlistId: input.playlistId, title: playlistTitle });
        } catch (error) {
          failures.push({ pubkey, reason: error instanceof Error ? error.message : 'Unknown error' });
        }
      }
      return { added: added.length, failures };
    },
    onSuccess: invalidate,
  });

  /** Remove someone's edit access. Their earlier contributions stay in the playlist. */
  const removeCollaborator = useMutation({
    mutationFn: async (input: { playlistId: string; pubkey: string }) => {
      return withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing) throw new Error('Playlist could not be loaded. Refresh and try again.');
        if (existing.isLiked || existing.isTunestrFavorites || existing.isOtherStreamsFavorites) throw new Error('This collection cannot be shared.');
        const pubkey = input.pubkey.toLowerCase();
        if (!existing.collaborators.includes(pubkey)) return;
        const event = buildPlaylistEvent({ ...existing, collaborators: existing.collaborators.filter(item => item !== pubkey) });
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
      });
    },
    onSuccess: invalidate,
  });

  /** Fold pending collaborator changes into the owner's snapshot. Runs automatically while Ostrify is open. */
  const foldCollaborativeOps = useMutation({
    mutationFn: async (input: { playlistId: string; expectedEventId?: string }) => {
      return withPlaylistWrite(input.playlistId, async (existing, foldIds) => {
        if (!existing || existing.collaborators.length === 0 || foldIds.length === 0) return false;
        if (input.expectedEventId && existing.event.id !== input.expectedEventId) return false;
        const event = buildPlaylistEvent({ ...existing, collaborators: existing.collaborators });
        await publishPlaylistTemplate(event, existing, foldIds);
        void queryClient.invalidateQueries({ queryKey: ['ostrify-public-playlists'] });
        return true;
      });
    },
    onSuccess: invalidate,
  });

  return {
    deletePlaylist,
    createPlaylist,
    updatePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    toggleLike,
    addTracksToPlaylist,
    reorderPlaylist,
    inviteCollaborators,
    removeCollaborator,
    foldCollaborativeOps,
  };
}

/** Convenience hook: is a given track in the user's Liked Songs? */
export function useIsLiked(trackId: string, playlistId = LIKED_SONGS_ID): boolean {
  const { data: playlists } = usePlaylists();
  const playlist = playlists?.find((item) => item.id === playlistId);
  return !!playlist?.trackIds.includes(trackId);
}
