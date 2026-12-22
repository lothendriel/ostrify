import { useCallback, useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';

import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLibraryPublish } from '@/hooks/useNostrPublish';
import { useViewerReadRelays } from '@/hooks/useViewerReadRelays';
import { fetchProfileEvents, newestProfile } from '@/lib/profileBatch';
import { getUserDataReadRelays } from '@/lib/appRelays';
import {
  changedProfileEdits,
  mergeProfileEdits,
  profileSnapshotFromLookup,
  type EditableProfileValues,
  type ProfileSnapshot,
} from '@/lib/profileMetadata';

export type { ProfileSnapshot } from '@/lib/profileMetadata';

/** The pre-save re-read is a one-shot write safety check, so it gets a longer budget. */
const SAVE_LOOKUP_TIMEOUT_MS = 6000;

export interface ProfileSaveInput {
  loaded: ProfileSnapshot;
  initial: EditableProfileValues;
  current: EditableProfileValues;
}

export interface ProfileSaveOutcome {
  /** False when the form matches the values it loaded, so nothing was published. */
  changed: boolean;
  /** True when relays held a newer profile than the one the form loaded; that version was used as the base. */
  updatedElsewhere: boolean;
  event?: NostrEvent;
}

/**
 * Load the signed-in user's kind 0 (newest event per Nostr) and save edits without ever
 * publishing a profile built only from Ostrify's fields.
 */
export function useProfileEditor() {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const viewerReadRelays = useViewerReadRelays();
  const { mutateAsync: publish } = useLibraryPublish({
    loginError: 'Log in to edit your profile.',
    noRelayError: 'Enable a write relay before editing your profile.',
    partialTitle: 'Profile update partially delivered',
    noConfirmError: 'No write relay confirmed the profile update. A relay may still have received it; refresh before retrying.',
  });
  const queryClient = useQueryClient();
  const pubkey = user?.pubkey;
  // Own profile lookups also read the NIP-65 write relays the profile was published to.
  const readRelayKey = [...new Set([
    ...viewerReadRelays,
    ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, pubkey ?? '', config.excludedUserRelays),
  ])].sort().join('|');
  const readRelays = useMemo(() => readRelayKey ? readRelayKey.split('|') : [], [readRelayKey]);

  const latest = useQuery<ProfileSnapshot>({
    queryKey: ['profile-editor', pubkey ?? ''],
    enabled: !!pubkey,
    // Always read fresh: a stale copy here could silently revert changes made in another client.
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // The open form must not be replaced while the user is editing because of a background refetch.
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!pubkey) throw new Error('Log in to edit your profile.');
      const result = await fetchProfileEvents(nostr, pubkey, { readRelays, waitForAll: true });
      return profileSnapshotFromLookup(pubkey, newestProfile(result.events, pubkey), { failed: result.failed, complete: result.complete });
    },
  });

  const save = useCallback(async ({ loaded, initial, current }: ProfileSaveInput): Promise<ProfileSaveOutcome> => {
    if (!pubkey) throw new Error('Log in to edit your profile.');
    if (loaded.pubkey !== pubkey) throw new Error('Your active account changed. Close this editor and open it again from the account you want to edit. Nothing was published.');

    const edits = changedProfileEdits(initial, current);
    if (!Object.keys(edits).length) return { changed: false, updatedElsewhere: false };

    // Re-read right before saving and merge onto whatever is newest now, so a change saved in
    // another client (Firewisp, Primal, ...) while this form was open is not reverted.
    const result = await fetchProfileEvents(nostr, loaded.pubkey, { readRelays, timeoutMs: SAVE_LOOKUP_TIMEOUT_MS, waitForAll: true });
    const fresh = profileSnapshotFromLookup(loaded.pubkey, newestProfile(result.events, loaded.pubkey), { failed: result.failed, complete: result.complete });

    const updatedElsewhere = fresh.event?.id !== loaded.event?.id;
    // If the fresh lookup is complete but no longer sees the profile this form loaded, keep the
    // loaded record as the base instead of wiping fields the user did not edit.
    const baseRecord = fresh.event ? fresh.record : loaded.record;
    const content = JSON.stringify(mergeProfileEdits(baseRecord, edits));
    const event = await publish({ kind: 0, content });

    // Refresh this account's profile everywhere in Ostrify.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['nostr', 'author', loaded.pubkey] }),
      queryClient.invalidateQueries({ queryKey: ['profile-editor', loaded.pubkey] }),
    ]);
    return { changed: true, updatedElsewhere, event };
  }, [pubkey, nostr, publish, queryClient, readRelays]);

  return useMemo(() => ({ latest, save }), [latest, save]);
}
