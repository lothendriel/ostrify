import { useCallback, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';
import { useCurrentUser } from './useCurrentUser';
import { useAppContext } from './useAppContext';
import { useLibraryPublish } from './useNostrPublish';
import { useToast } from './useToast';
import { getUserDataReadRelays } from '@/lib/appRelays';
import { queryLibraryEvents, queryLibraryEventsSafe } from '@/lib/libraryQuery';
import { outboxRelaysForAuthors } from '@/lib/outboxRelays';
import { isOstrifyMusicPlaylist } from '@/lib/musicPlaylists';
import {
  hasWrapFailure,
  PLAYLIST_INVITE_TAG,
  readRumor,
  readSeal,
  rememberWrapFailure,
  rememberWrapLabel,
  rumorHasFriendTag,
  wrapLedgerFor,
  type Rumor,
} from '@/lib/wrapLedger';
import {
  COLLAB_PLAYLIST_OP_KIND,
  COLLAB_PLAYLIST_TOPIC,
  collabPlaylistCoordinate,
  hasCollabPlaylistInvite,
  isPlaylistId,
  mergeCollaborativeTracks,
  parseCollabOpEvent,
  parsePlaylistSnapshot,
  readCollabPlaylistInvites,
  readPlaylistOps,
  rememberCollabPlaylistInvite,
  type CollabOpEvent,
  type CollabPlaylistInvite,
  type PlaylistOperation,
} from '@/lib/collabPlaylists';
import { broadcastCollabPlaylistOp, pendingCollabOps } from '@/lib/collabPlaylistLive';
import { applyLiveCollabOp } from '@/lib/collabLiveCache';

const HEX = /^[0-9a-f]{64}$/;
/** Most gift wraps opened for one invite scan. */
const MAX_WRAP_SCAN = 60;

/** A public playlist owned by someone else that the signed-in user was invited to edit. */
export interface CollaborativePlaylist {
  id: string;
  ownerPubkey: string;
  title: string;
  description?: string;
  image?: string;
  event: NostrEvent;
  /** The owner's snapshot plus collaborator changes that are not folded into it yet. */
  trackIds: string[];
  collaborators: string[];
  /** Operation events behind trackIds that are not folded into the snapshot yet. */
  pendingOps: CollabOpEvent[];
  createdAt: number;
}

function baseReadRelays(config: ReturnType<typeof useAppContext>['config'], userPubkey: string): string[] {
  return getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, userPubkey, config.excludedUserRelays);
}

function withOwnWriteRelays(config: ReturnType<typeof useAppContext>['config'], readRelays: string[]): string[] {
  const appWriteRelays = config.relayMetadata.relays.filter(relay => relay.write).map(relay => relay.url);
  return [...new Set([...readRelays, ...appWriteRelays])];
}

async function dmRelaysFor(
  nostr: ReturnType<typeof useNostr>['nostr'],
  pubkey: string,
  readRelays: string[],
  signal: AbortSignal,
): Promise<string[]> {
  const events = (await queryLibraryEvents(nostr, readRelays, [{ kinds: [10050], authors: [pubkey], limit: 10 }], signal, { waitForAll: true })).events;
  return [...new Set((events.sort((left, right) => right.created_at - left.created_at)[0]?.tags ?? [])
    .filter(([name]) => name === 'relay')
    .map(([, url]) => {
      try {
        const parsed = new URL(url);
        return parsed.protocol === 'wss:' && !parsed.username && !parsed.password ? parsed.href : '';
      } catch {
        return '';
      }
    })
    .filter(Boolean))].slice(0, 5);
}

/** Read a verified kind-14 rumor as a collaborative playlist invite, when it carries a valid invite tag. */
function collabInviteFromRumor(rumor: Rumor, recipient: string): CollabPlaylistInvite | undefined {
  const tag = rumor.tags.find(([name]) => name === PLAYLIST_INVITE_TAG);
  if (!tag || tag.length < 3) return undefined;
  const id = tag[1];
  const owner = tag[2]?.toLowerCase() ?? '';
  if (!isPlaylistId(id) || !HEX.test(owner) || owner !== rumor.pubkey.toLowerCase()) return undefined;
  if (!rumor.tags.some(([name, value]) => name === 'p' && value?.toLowerCase() === recipient.toLowerCase())) return undefined;
  return { id, owner, title: tag[3]?.trim().slice(0, 160) || undefined, invitedAt: rumor.created_at };
}

/**
 * Open the newest NIP-17 gift wraps and keep any collaborative playlist invites on this device.
 * Wraps already classified as something else are skipped without asking the signer again.
 */
async function scanCollabInvites(
  user: NonNullable<ReturnType<typeof useCurrentUser>['user']>,
  nostr: ReturnType<typeof useNostr>['nostr'],
  signal: AbortSignal,
  readRelays: string[],
): Promise<number> {
  if (!user.signer.nip44) return 0;
  const dmRelays = await dmRelaysFor(nostr, user.pubkey, readRelays, signal);
  if (dmRelays.length === 0) return 0;
  const wraps = (await queryLibraryEvents(nostr, dmRelays, [{ kinds: [1059], '#p': [user.pubkey], limit: 300 }], signal, { waitForAll: true })).events
    .filter(wrap => verifyEvent(wrap))
    .sort((left, right) => right.created_at - left.created_at)
    .slice(0, MAX_WRAP_SCAN);
  const storedKeys = new Set(readCollabPlaylistInvites(user.pubkey).map(invite => `${invite.owner}:${invite.id}`));
  let added = 0;
  for (const wrap of wraps) {
    if (signal.aborted) break;
    const known = wrapLedgerFor(user.pubkey).get(wrap.id);
    if (known && known.label !== 'playlist-invite') continue;
    if (known?.label === 'playlist-invite' && known.host && known.playlistId && storedKeys.has(`${known.host}:${known.playlistId}`)) continue;
    if (hasWrapFailure(user.pubkey, wrap.id)) continue;

    let sealJson: string;
    try {
      sealJson = await user.signer.nip44.decrypt(wrap.pubkey, wrap.content);
    } catch {
      rememberWrapFailure(user.pubkey, wrap.id, wrap.pubkey);
      continue;
    }
    const seal = readSeal(sealJson);
    if (!seal) {
      rememberWrapLabel(user.pubkey, { id: wrap.id, label: 'other', author: wrap.pubkey });
      continue;
    }
    let rumorJson: string;
    try {
      rumorJson = await user.signer.nip44.decrypt(seal.pubkey, seal.content);
    } catch {
      rememberWrapFailure(user.pubkey, wrap.id, wrap.pubkey);
      continue;
    }
    const rumor = readRumor(rumorJson, seal.pubkey);
    const invite = rumor ? collabInviteFromRumor(rumor, user.pubkey) : undefined;
    if (invite) {
      rememberCollabPlaylistInvite(user.pubkey, invite);
      storedKeys.add(`${invite.owner}:${invite.id}`);
      added += 1;
      rememberWrapLabel(user.pubkey, { id: wrap.id, label: 'playlist-invite', author: wrap.pubkey, host: invite.owner, playlistId: invite.id });
    } else {
      rememberWrapLabel(user.pubkey, { id: wrap.id, label: rumor && rumorHasFriendTag(rumor.tags) ? 'friend-message' : 'other', author: wrap.pubkey });
    }
  }
  return added;
}

/** Explicitly scan the NIP-17 inbox for collaborative playlist invitations. */
export function useCollabPlaylistInviteScan() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const userPubkey = user?.pubkey ?? '';
  const relayConfigKey = JSON.stringify([config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, config.excludedUserRelays]);
  const readRelays = useMemo(
    () => baseReadRelays(config, userPubkey),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userPubkey, relayConfigKey],
  );
  const canScan = !!user?.signer.nip44;
  const scan = useCallback(async (): Promise<{ ok: boolean; added: number }> => {
    if (!user?.signer.nip44) return { ok: false, added: 0 };
    try {
      const added = await scanCollabInvites(user, nostr, AbortSignal.timeout(15_000), readRelays);
      await queryClient.invalidateQueries({ queryKey: ['collab-playlists'] });
      return { ok: true, added };
    } catch {
      return { ok: false, added: 0 };
    }
  }, [user, nostr, readRelays, queryClient]);
  return { scan, canScan };
}

/** Whether an event is a collaborative playlist the signed-in user may edit (they are not the owner). */
function snapshotForCollaborator(event: NostrEvent, userPubkey: string) {
  if (event.kind !== 30003 || !verifyEvent(event)) return undefined;
  if (event.pubkey.toLowerCase() === userPubkey) return undefined;
  if (!isOstrifyMusicPlaylist(event)) return undefined;
  const snapshot = parsePlaylistSnapshot(event);
  if (!snapshot || !snapshot.collaborators.includes(userPubkey)) return undefined;
  return snapshot;
}

/** Collaborative playlists other people invited the signed-in user to edit. */
export function useCollaborativePlaylists(enabled = true, options: { refetchInterval?: number | false } = {}) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const userPubkey = user?.pubkey ?? '';
  const relayConfigKey = JSON.stringify([config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, config.excludedUserRelays]);
  const readRelays = useMemo(
    () => baseReadRelays(config, userPubkey),
    // config identity is stable per account; the joined key keeps the memo honest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userPubkey, relayConfigKey],
  );
  const relayKey = readRelays.join('|');
  const queryKey = ['collab-playlists', userPubkey, relayKey];

  const query = useQuery<CollaborativePlaylist[]>({
    queryKey,
    enabled: enabled && !!user && !!relayKey,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: options.refetchInterval,
    queryFn: async ({ signal }) => {
      if (!user) return [];
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);

      // Read only invitations already saved on this device. Checking the NIP-17 inbox is an explicit action.
      const invites = readCollabPlaylistInvites(user.pubkey);
      const baseRelays = withOwnWriteRelays(config, readRelays);
      // Invited playlists live on the owner's write relays, which may not be among the user's read relays.
      const inviteOwners = [...new Set(invites.map(invite => invite.owner))];
      const ownerOutbox = inviteOwners.length
        ? await outboxRelaysForAuthors(nostr, baseRelays, inviteOwners, AbortSignal.timeout(6_000)).catch(() => [] as string[])
        : [];
      const queryRelays = [...new Set([...baseRelays, ...ownerOutbox])];

      const filters: NostrFilter[] = [{ kinds: [30003], '#p': [user.pubkey], limit: 100 }];
      const idsByOwner = new Map<string, string[]>();
      for (const invite of invites) {
        const ids = idsByOwner.get(invite.owner) ?? [];
        if (!ids.includes(invite.id)) ids.push(invite.id);
        idsByOwner.set(invite.owner, ids);
      }
      for (const [owner, ids] of idsByOwner) {
        filters.push({ kinds: [30003], authors: [owner], '#d': ids, limit: ids.length });
      }
      const playlistEvents = (await queryLibraryEventsSafe(nostr, queryRelays, filters, timeout)).events;

      const candidates = new Map<string, { event: NostrEvent; snapshot: NonNullable<ReturnType<typeof parsePlaylistSnapshot>> }>();
      for (const event of playlistEvents) {
        const snapshot = snapshotForCollaborator(event, user.pubkey);
        if (!snapshot) continue;
        const coordinate = collabPlaylistCoordinate(snapshot.ownerPubkey, snapshot.id);
        const existing = candidates.get(coordinate);
        if (!existing || event.created_at > existing.event.created_at || (event.created_at === existing.event.created_at && event.id < existing.event.id)) {
          candidates.set(coordinate, { event, snapshot });
        }
      }
      if (candidates.size === 0) return [];

      const coordinates = [...candidates.keys()];
      const owners = [...new Set([...candidates.values()].map(candidate => candidate.snapshot.ownerPubkey))];
      // A NIP-09 deletion request hides the playlist unless the owner republished it afterwards.
      const deletions = (await queryLibraryEventsSafe(nostr, queryRelays, [{ kinds: [5], authors: owners, '#a': coordinates, limit: 200 }], timeout)).events;
      const deletedAt = new Map<string, number>();
      for (const deletion of deletions) {
        if (deletion.kind !== 5 || !verifyEvent(deletion)) continue;
        for (const [name, value] of deletion.tags) {
          const coordinate = name === 'a' ? value.toLowerCase() : '';
          if (!coordinates.includes(coordinate)) continue;
          if (!coordinate.startsWith(`30003:${deletion.pubkey.toLowerCase()}:`)) continue;
          deletedAt.set(coordinate, Math.max(deletedAt.get(coordinate) ?? 0, deletion.created_at));
        }
      }

      const live = [...candidates.entries()].filter(([coordinate, candidate]) => {
        const at = deletedAt.get(coordinate);
        return at === undefined || candidate.event.created_at > at;
      });
      const allCollaborators = [...new Set(live.flatMap(([, candidate]) => candidate.snapshot.collaborators))];
      const collaboratorOutbox = allCollaborators.length
        ? await outboxRelaysForAuthors(nostr, baseRelays, allCollaborators, AbortSignal.timeout(6_000)).catch(() => [] as string[])
        : [];
      const ops = await readPlaylistOps(
        nostr,
        [...new Set([...queryRelays, ...collaboratorOutbox])],
        live.map(([coordinate]) => coordinate),
        allCollaborators,
        AbortSignal.timeout(8_000),
      ).catch(() => [] as CollabOpEvent[]);

      return live.map(([coordinate, { event, snapshot }]) => {
        const merged = mergeCollaborativeTracks(snapshot.trackIds, snapshot.appliedOpIds, coordinate, snapshot.collaborators, ops);
        return {
          id: snapshot.id,
          ownerPubkey: snapshot.ownerPubkey,
          title: snapshot.title,
          description: snapshot.description,
          image: snapshot.image,
          event,
          trackIds: merged.trackIds,
          collaborators: snapshot.collaborators,
          pendingOps: pendingCollabOps(ops, coordinate, snapshot.collaborators, snapshot.appliedOpIds),
          createdAt: event.created_at,
        };
      }).sort((left, right) => right.createdAt - left.createdAt);
    },
  });

  return { ...query, hasReadRelays: !!relayKey };
}

/** One collaborative playlist opened by owner and id (for example from an invite link). */
export function useCollaborativePlaylist(ownerPubkey: string | undefined, id: string | undefined, enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const userPubkey = user?.pubkey ?? '';
  const relayConfigKey = JSON.stringify([config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, config.excludedUserRelays]);
  const readRelays = useMemo(
    () => baseReadRelays(config, userPubkey),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userPubkey, relayConfigKey],
  );
  const owner = (ownerPubkey ?? '').toLowerCase();
  const isValid = !!user && HEX.test(owner) && isPlaylistId(id) && owner !== user.pubkey;

  const query = useQuery<CollaborativePlaylist | null>({
    queryKey: ['collab-playlist', userPubkey, owner, id ?? '', readRelays.join('|')],
    enabled: enabled && isValid,
    staleTime: 20_000,
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      if (!user || !isValid || !id) return null;
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const coordinate = collabPlaylistCoordinate(owner, id);
      const baseRelays = withOwnWriteRelays(config, readRelays);
      const outbox = await outboxRelaysForAuthors(nostr, baseRelays, [owner], AbortSignal.timeout(6_000)).catch(() => [] as string[]);
      const relays = [...new Set([...baseRelays, ...outbox])];
      const events = (await queryLibraryEventsSafe(nostr, relays, [{ kinds: [30003], authors: [owner], '#d': [id], limit: 5 }], timeout)).events
        .filter(event => event.kind === 30003 && event.pubkey.toLowerCase() === owner && verifyEvent(event))
        .sort((left, right) => right.created_at - left.created_at || left.id.localeCompare(right.id));
      const event = events[0];
      const snapshot = event ? snapshotForCollaborator(event, user.pubkey) : undefined;
      if (!snapshot || snapshot.id !== id) return null;

      const deletions = (await queryLibraryEventsSafe(nostr, relays, [{ kinds: [5], authors: [owner], '#a': [coordinate], limit: 20 }], timeout)).events;
      const requestedAt = Math.max(0, ...deletions
        .filter(deletion => deletion.kind === 5 && verifyEvent(deletion) && deletion.pubkey.toLowerCase() === owner
          && deletion.tags.some(([name, value]) => name === 'a' && value?.toLowerCase() === coordinate))
        .map(deletion => deletion.created_at));
      if (requestedAt > 0 && requestedAt >= event.created_at) return null;

      // Remember the invitation on this device, so the playlist stays in the library.
      const knownInvite = hasCollabPlaylistInvite(user.pubkey, owner, id);
      rememberCollabPlaylistInvite(user.pubkey, { id, owner, title: snapshot.title, invitedAt: event.created_at });
      if (!knownInvite) void queryClient.invalidateQueries({ queryKey: ['collab-playlists'] });

      const collabOutbox = await outboxRelaysForAuthors(nostr, baseRelays, [...snapshot.collaborators, owner], AbortSignal.timeout(6_000)).catch(() => [] as string[]);
      const ops = await readPlaylistOps(nostr, [...new Set([...relays, ...collabOutbox])], [coordinate], snapshot.collaborators, AbortSignal.timeout(8_000)).catch(() => [] as CollabOpEvent[]);
      const merged = mergeCollaborativeTracks(snapshot.trackIds, snapshot.appliedOpIds, coordinate, snapshot.collaborators, ops);
      return {
        id: snapshot.id,
        ownerPubkey: owner,
        title: snapshot.title,
        description: snapshot.description,
        image: snapshot.image,
        event,
        trackIds: merged.trackIds,
        collaborators: snapshot.collaborators,
        pendingOps: pendingCollabOps(ops, coordinate, snapshot.collaborators, snapshot.appliedOpIds),
        createdAt: event.created_at,
      };
    },
  });

  return { ...query, hasReadRelays: readRelays.length > 0 };
}

/**
 * Track ids for a public playlist after applying collaborator changes that are not folded into
 * its snapshot yet. Returns the playlist's own track list until the merged one is ready.
 */
export function useCollabMergedTrackIds(
  playlist: { pubkey: string; id: string; event: NostrEvent; trackIds: string[]; collaborators: string[]; appliedOpIds?: string[] } | undefined,
) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const relayConfigKey = JSON.stringify([config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, config.excludedUserRelays]);
  const readRelays = useMemo(
    () => baseReadRelays(config, ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [relayConfigKey],
  );
  const collaborators = playlist?.collaborators ?? [];
  const enabled = !!playlist && collaborators.length > 0;
  const query = useQuery<string[]>({
    queryKey: ['collab-merged-tracks', playlist?.pubkey ?? '', playlist?.id ?? '', playlist?.event.id ?? '', collaborators.join(','), readRelays.join('|')],
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!playlist) return [];
      const baseRelays = withOwnWriteRelays(config, readRelays);
      const outbox = await outboxRelaysForAuthors(nostr, baseRelays, [playlist.pubkey, ...collaborators], AbortSignal.timeout(6_000)).catch(() => [] as string[]);
      const relays = [...new Set([...baseRelays, ...outbox])];
      const coordinate = collabPlaylistCoordinate(playlist.pubkey, playlist.id);
      const ops = await readPlaylistOps(nostr, relays, [coordinate], collaborators, AbortSignal.timeout(8_000)).catch(() => [] as CollabOpEvent[]);
      return mergeCollaborativeTracks(playlist.trackIds, playlist.appliedOpIds ?? [], coordinate, collaborators, ops).trackIds;
    },
  });
  return query.data ?? playlist?.trackIds ?? [];
}

/** Publish a collaborator's change to a collaborative playlist. */
export function useCollabPlaylistActions() {
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['collab-playlists'] });
    void queryClient.invalidateQueries({ queryKey: ['collab-playlist'] });
    void queryClient.invalidateQueries({ queryKey: ['collab-merged-tracks'] });
    void queryClient.invalidateQueries({ queryKey: ['playlists'] });
  };

  const publishOps = async (playlist: { ownerPubkey: string; id: string }, ops: PlaylistOperation[]) => {
    if (!user) throw new Error('Log in to change a collaborative playlist.');
    if (ops.length === 0) return;
    const owner = playlist.ownerPubkey.toLowerCase();
    if (!HEX.test(owner) || !isPlaylistId(playlist.id)) throw new Error('This collaborative playlist is not valid.');
    const event = await publish({
      kind: COLLAB_PLAYLIST_OP_KIND,
      content: JSON.stringify({ ops }),
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['a', collabPlaylistCoordinate(owner, playlist.id)],
        ['t', COLLAB_PLAYLIST_TOPIC],
        ['p', owner],
        ['alt', 'Ostrify collaborative playlist change'],
      ],
    });
    // Show the change here right away and hand it to any open collaborator mesh.
    const parsed = parseCollabOpEvent(event);
    if (parsed) {
      applyLiveCollabOp(queryClient, parsed);
      broadcastCollabPlaylistOp(event);
    }
  };

  const errorToast = (title: string) => (error: Error) => toast({ title, description: error.message, variant: 'destructive' });

  const addTrack = useMutation({
    mutationFn: async (input: { playlist: { ownerPubkey: string; id: string }; trackId: string }) => {
      await publishOps(input.playlist, [{ op: 'add', trackId: input.trackId }]);
    },
    onSuccess: invalidate,
    onError: errorToast('Could not add to collaborative playlist'),
  });

  const addTracks = useMutation({
    mutationFn: async (input: { playlist: { ownerPubkey: string; id: string }; trackIds: string[] }) => {
      await publishOps(input.playlist, input.trackIds.map(trackId => ({ op: 'add' as const, trackId })));
    },
    onSuccess: invalidate,
    onError: errorToast('Could not add to collaborative playlist'),
  });

  const removeTrack = useMutation({
    mutationFn: async (input: { playlist: { ownerPubkey: string; id: string }; trackId: string }) => {
      await publishOps(input.playlist, [{ op: 'remove', trackId: input.trackId }]);
    },
    onSuccess: invalidate,
    onError: errorToast('Could not update collaborative playlist'),
  });

  const reorder = useMutation({
    mutationFn: async (input: { playlist: { ownerPubkey: string; id: string }; trackIds: string[] }) => {
      await publishOps(input.playlist, [{ op: 'reorder', trackIds: input.trackIds }]);
    },
    onSuccess: invalidate,
    onError: errorToast('Could not reorder collaborative playlist'),
  });

  return { addTrack, addTracks, removeTrack, reorder };
}
