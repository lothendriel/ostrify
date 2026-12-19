import { useEffect, useRef } from 'react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlaylistActions, usePlaylists } from '@/hooks/usePlaylists';

/**
 * Fold pending collaborator changes into the owner's playlist snapshots while Ostrify is open,
 * so the playlist event everyone reads stays current for clients that do not know about the
 * operations. Every Ostrify client shows the changes immediately either way.
 *
 * A signature that was already tried is not tried again in this session, so a refused or
 * interrupted signature does not keep prompting. A later change gets a new signature.
 */
export function CollabPlaylistSync() {
  const { user } = useCurrentUser();
  const { data: playlists } = usePlaylists();
  const { foldCollaborativeOps } = usePlaylistActions();
  const attempted = useRef<Set<string>>(new Set());
  const fold = foldCollaborativeOps.mutate;

  useEffect(() => {
    if (!user || !playlists) return;
    const pending = playlists.filter(playlist =>
      playlist.collaborators.length > 0
      && playlist.pendingOpIds.length > 0
      && !playlist.isLiked && !playlist.isTunestrFavorites && !playlist.isOtherStreamsFavorites);
    for (const playlist of pending) {
      const signature = `${playlist.id}:${playlist.event.id}:${playlist.pendingOpIds.join(',')}`;
      if (attempted.current.has(signature)) continue;
      attempted.current.add(signature);
      if (attempted.current.size > 200) {
        attempted.current = new Set([...attempted.current].slice(-100));
      }
      fold({ playlistId: playlist.id, expectedEventId: playlist.event.id });
    }
  }, [user, playlists, fold]);

  return null;
}
