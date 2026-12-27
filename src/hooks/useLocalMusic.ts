import { useEffect, useState, useSyncExternalStore } from "react";
import {
  ensureLocalLibraryLoaded,
  getCachedLocalArtworkUrl,
  getLocalLibrarySnapshot,
  resolveLocalArtworkUrl,
  subscribeLocalLibrary,
  type LocalLibrarySnapshot,
} from "@/lib/localMusic";

/** Subscribe to the browser-local music library, loading it from IndexedDB on first use. */
export function useLocalMusicLibrary(enabled = true): LocalLibrarySnapshot {
  const snapshot = useSyncExternalStore(subscribeLocalLibrary, getLocalLibrarySnapshot, getLocalLibrarySnapshot);
  useEffect(() => {
    if (enabled) void ensureLocalLibraryLoaded();
  }, [enabled]);
  return snapshot;
}

/** Resolve embedded cover art for a local track to a blob URL. */
export function useLocalArtworkUrl(localId: string | undefined): string | undefined {
  const [resolved, setResolved] = useState<{ id: string; url?: string }>();

  useEffect(() => {
    if (!localId || getCachedLocalArtworkUrl(localId) !== undefined) return;
    let cancelled = false;
    void resolveLocalArtworkUrl(localId).then(url => {
      if (!cancelled) setResolved({ id: localId, url });
    });
    return () => { cancelled = true; };
  }, [localId]);

  if (!localId) return undefined;
  const cached = getCachedLocalArtworkUrl(localId);
  if (cached !== undefined) return cached ?? undefined;
  return resolved?.id === localId ? resolved.url : undefined;
}
