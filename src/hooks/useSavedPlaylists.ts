import { useNostr } from "@nostrify/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { useToast } from "@/hooks/useToast";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { queryLibraryEvents, nextLibraryTimestamp } from "@/lib/libraryQuery";
import { homeSessionQueryKey } from "@/lib/homeSession";
import { MUSIC_PLAYLIST_TOPIC, PLAYLIST_VISIBILITY_TAG } from "@/lib/musicPlaylists";
import { parsePublicMusicPlaylist } from "@/lib/publicMusicPlaylists";
import {
  buildSavedPlaylistTags,
  ownerTrackRefs,
  parseSavedPlaylistReference,
  savedPlaylistCoordinate,
  savedPlaylistId,
  type SavedPlaylistReference,
} from "@/lib/savedPlaylists";

export interface SavedPlaylist {
  /** The listener's reference id. */
  id: string;
  ownerPubkey: string;
  ownerDTag: string;
  /** Owner's playlist title, read from their current event. */
  title: string;
  trackIds: string[];
  image?: string;
  /** When the listener added this reference to their library. */
  addedAt: number;
  /** False when the owner's playlist can no longer be found (for example, deleted). */
  available: boolean;
}

const PLAYLIST_KIND = 30003;

/** The listener's own visibility setting, shared with their other playlists. */
function visibilityFor(event: NostrEvent | undefined): "public" | "private" {
  return event?.tags.some(([name, value]) => name === PLAYLIST_VISIBILITY_TAG && value === "private") ? "private" : "public";
}

/** Saved playlists in the listener's library, each resolved to the owner's current playlist. */
export function useSavedPlaylists(enabled = true, sessionScope?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const readRelayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays).join("|");
  const queryKey = homeSessionQueryKey(
    sessionScope ? `${sessionScope}:${user?.pubkey ?? "public"}` : undefined,
    ["saved-playlists", user?.pubkey ?? "", readRelayKey],
  );

  return useQuery<SavedPlaylist[]>({
    queryKey,
    enabled: enabled && !!user && !!readRelayKey,
    staleTime: sessionScope ? Infinity : 0,
    retry: 3,
    queryFn: async ({ signal }) => {
      if (!user) return [];
      const readRelays = readRelayKey.split("|");
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const references = await queryLibraryEvents(nostr, readRelays, [{ kinds: [PLAYLIST_KIND], authors: [user.pubkey], "#t": [MUSIC_PLAYLIST_TOPIC], limit: 200 }], timeout);
      const saved = references.events
        .map(parseSavedPlaylistReference)
        .filter((reference): reference is SavedPlaylistReference => !!reference);
      if (saved.length === 0) return [];

      // Resolve each reference to the owner's current playlist event, one query per owner.
      const byOwner = new Map<string, string[]>();
      for (const reference of saved) {
        const dTags = byOwner.get(reference.ownerPubkey) ?? [];
        dTags.push(reference.ownerDTag);
        byOwner.set(reference.ownerPubkey, dTags);
      }
      // Use the same bounded relay reader as the reference query, and wait for every relay.
      // A quick pool query can end before cold relays answer, which would wrongly mark playlists unavailable.
      const ownerEvents = new Map<string, NostrEvent>();
      let ownerLookupComplete = true;
      await Promise.all([...byOwner].map(async ([owner, dTags]) => {
        const result = await queryLibraryEvents(nostr, readRelays, [{ kinds: [PLAYLIST_KIND], authors: [owner], "#d": dTags, limit: dTags.length }], timeout, { waitForAll: true });
        if (!result.complete) ownerLookupComplete = false;
        for (const event of result.events) {
          const d = event.tags.find(([name]) => name === "d")?.[1];
          if (d) ownerEvents.set(savedPlaylistCoordinate(owner, d), event);
        }
      }));

      // If some relays did not answer and an owner playlist is missing, the result is unknown, not removed.
      // Throwing lets TanStack Query retry instead of caching a false "unavailable" state.
      const missingOwner = saved.some(reference => !ownerEvents.has(savedPlaylistCoordinate(reference.ownerPubkey, reference.ownerDTag)));
      if (missingOwner && !ownerLookupComplete) throw new Error("Saved playlists are still loading from relays.");

      return saved.map(reference => {
        const owner = ownerEvents.get(savedPlaylistCoordinate(reference.ownerPubkey, reference.ownerDTag));
        const title = owner?.tags.find(([name]) => name === "title")?.[1];
        return {
          id: reference.id,
          ownerPubkey: reference.ownerPubkey,
          ownerDTag: reference.ownerDTag,
          title: title || "Unavailable playlist",
          trackIds: ownerTrackRefs(owner),
          image: owner?.tags.find(([name]) => name === "image")?.[1],
          addedAt: reference.event.created_at,
          // A missing, private, or non-public owner playlist reads as unavailable, not as empty.
          available: !!owner && !!parsePublicMusicPlaylist(owner),
        };
      });
    },
  });
}

/** Add or remove a saved-playlist reference in the listener's library. The owner's playlist is never changed. */
export function useSavedPlaylistActions() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const { mutateAsync: publish } = useLibraryPublish();
  const { toast } = useToast();
  const readRelayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["saved-playlists"] });
  };

  /** Whether the listener already has this owner playlist saved. */
  const isSaved = (saved: SavedPlaylist[] | undefined, ownerPubkey: string, ownerDTag: string) =>
    !!saved?.some(item => item.id === savedPlaylistId(ownerPubkey, ownerDTag));

  const save = useMutation({
    mutationFn: async (input: { ownerPubkey: string; ownerDTag: string }) => {
      if (!user) throw new Error("Log in to save playlists.");
      const id = savedPlaylistId(input.ownerPubkey, input.ownerDTag);
      // Read the listener's own visibility from their playlists, so the reference follows it.
      const mine = await queryLibraryEvents(nostr, readRelayKey, [{ kinds: [PLAYLIST_KIND], authors: [user.pubkey], "#t": [MUSIC_PLAYLIST_TOPIC], limit: 50 }], AbortSignal.timeout(8000));
      const visibility = visibilityFor(mine.events.find(event => !event.tags.some(([name, value]) => name === "d" && value === id)));
      // A new event must be newer than any existing reference with the same id, or relays keep the old one.
      const existing = mine.events.find(event => event.tags.some(([name, value]) => name === "d" && value === id));
      const created_at = await nextLibraryTimestamp(existing?.created_at ?? 0);
      await publish({
        kind: PLAYLIST_KIND,
        content: "",
        created_at,
        tags: buildSavedPlaylistTags(input.ownerPubkey, input.ownerDTag, visibility),
      });
    },
    onSuccess: () => { toast({ title: "Saved to your library" }); invalidate(); },
    onError: error => toast({ title: "Could not save playlist", description: error.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: async (input: { id: string }) => {
      if (!user) throw new Error("Log in to manage your library.");
      // The reference is the listener's own event, so a NIP-09 deletion removes only the reference.
      const reference = await queryLibraryEvents(nostr, readRelayKey, [{ kinds: [PLAYLIST_KIND], authors: [user.pubkey], "#d": [input.id], limit: 1 }], AbortSignal.timeout(8000));
      const event = reference.events[0];
      if (!event) throw new Error("This saved playlist could not be found. Refresh and try again.");
      const created_at = await nextLibraryTimestamp(event.created_at);
      await publish({ kind: 5, content: "Removed saved playlist", created_at, tags: [["a", `${PLAYLIST_KIND}:${user.pubkey}:${input.id}`], ["e", event.id]] });
    },
    onSuccess: () => { toast({ title: "Removed from your library" }); invalidate(); },
    onError: error => toast({ title: "Could not remove playlist", description: error.message, variant: "destructive" }),
  });

  return { save, remove, isSaved, invalidate };
}
