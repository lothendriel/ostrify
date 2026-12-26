import { useCallback, useEffect, useMemo, useState } from 'react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import {
  LIBRARY_ORGANIZATION_EVENT,
  readLibraryOrganization,
  writeLibraryOrganization,
  type LibraryOrganization,
  type PlaylistOrganization,
} from '@/lib/libraryOrganization';

function withId(ids: string[], id: string, present: boolean): string[] {
  if (present) return ids.includes(id) ? ids : [...ids, id];
  return ids.filter(item => item !== id);
}

/**
 * Account-scoped pins, playlist folders, and playlist tags stored only in this browser.
 * Kept local so existing kind 30003 bookmark sets stay fully compatible with other clients.
 */
export function useLibraryOrganization() {
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? 'anonymous';
  const [state, setState] = useState(() => ({ owner, data: readLibraryOrganization(owner) }));

  useEffect(() => {
    setState({ owner, data: readLibraryOrganization(owner) });
    if (typeof window === 'undefined') return;
    const refresh = (event: Event) => {
      if (event instanceof CustomEvent) {
        const detail = event.detail as { owner?: unknown } | null;
        if (typeof detail?.owner === 'string' && detail.owner !== owner) return;
      }
      setState({ owner, data: readLibraryOrganization(owner) });
    };
    window.addEventListener('storage', refresh);
    window.addEventListener(LIBRARY_ORGANIZATION_EVENT, refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener(LIBRARY_ORGANIZATION_EVENT, refresh);
    };
  }, [owner]);

  const organization = state.owner === owner ? state.data : readLibraryOrganization(owner);

  const update = useCallback((updater: (current: LibraryOrganization) => LibraryOrganization) => {
    const next = updater(readLibraryOrganization(owner));
    writeLibraryOrganization(owner, next);
    setState({ owner, data: next });
  }, [owner]);

  const pinnedPlaylists = useMemo(() => new Set(organization.pinnedPlaylists), [organization.pinnedPlaylists]);
  const pinnedAlbums = useMemo(() => new Set(organization.pinnedAlbums), [organization.pinnedAlbums]);

  const folders = useMemo(() => {
    const names = new Set<string>();
    for (const details of Object.values(organization.playlists)) {
      if (details.folder) names.add(details.folder);
    }
    return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  }, [organization.playlists]);

  const tags = useMemo(() => {
    const names = new Set<string>();
    for (const details of Object.values(organization.playlists)) {
      for (const tag of details.tags) names.add(tag);
    }
    return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  }, [organization.playlists]);

  const setPlaylistPinned = useCallback((id: string, pinned: boolean) => {
    if (!id) return;
    update(current => ({ ...current, pinnedPlaylists: withId(current.pinnedPlaylists, id, pinned) }));
  }, [update]);

  const togglePlaylistPin = useCallback((id: string) => {
    if (!id) return;
    update(current => ({ ...current, pinnedPlaylists: withId(current.pinnedPlaylists, id, !current.pinnedPlaylists.includes(id)) }));
  }, [update]);

  const setAlbumPinned = useCallback((id: string, pinned: boolean) => {
    if (!id) return;
    update(current => ({ ...current, pinnedAlbums: withId(current.pinnedAlbums, id, pinned) }));
  }, [update]);

  const toggleAlbumPin = useCallback((id: string) => {
    if (!id) return;
    update(current => ({ ...current, pinnedAlbums: withId(current.pinnedAlbums, id, !current.pinnedAlbums.includes(id)) }));
  }, [update]);

  const getPlaylistOrganization = useCallback((id: string): PlaylistOrganization => {
    const details = organization.playlists[id];
    return { folder: details?.folder, tags: details?.tags ?? [] };
  }, [organization.playlists]);

  const setPlaylistOrganization = useCallback((id: string, details: PlaylistOrganization) => {
    if (!id) return;
    const folder = details.folder?.trim().slice(0, 40) || undefined;
    const seen = new Set<string>();
    const cleanedTags: string[] = [];
    for (const raw of details.tags) {
      const tag = raw.trim().replace(/^#+/, '').slice(0, 30);
      if (!tag) continue;
      const key = tag.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      cleanedTags.push(tag);
      if (cleanedTags.length >= 20) break;
    }
    update(current => {
      const playlists = { ...current.playlists };
      if (!folder && cleanedTags.length === 0) delete playlists[id];
      else playlists[id] = folder ? { folder, tags: cleanedTags } : { tags: cleanedTags };
      return { ...current, playlists };
    });
  }, [update]);

  const clearPlaylistOrganization = useCallback((id: string) => {
    if (!id) return;
    update(current => {
      if (!(id in current.playlists)) return current;
      const playlists = { ...current.playlists };
      delete playlists[id];
      return { ...current, playlists };
    });
  }, [update]);

  return {
    organization,
    pinnedPlaylists,
    pinnedAlbums,
    folders,
    tags,
    isPlaylistPinned: (id: string) => pinnedPlaylists.has(id),
    isAlbumPinned: (id: string) => pinnedAlbums.has(id),
    getPlaylistOrganization,
    setPlaylistPinned,
    togglePlaylistPin,
    setAlbumPinned,
    toggleAlbumPin,
    setPlaylistOrganization,
    clearPlaylistOrganization,
  };
}
