import { useCallback, useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';

import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLibraryPublish } from '@/hooks/useNostrPublish';
import { fetchProfileEvents, newestProfile } from '@/lib/profileBatch';
import {
  changedProfileEdits,
  mergeProfileEdits,
  parseProfileContent,
  type EditableProfileValues,
  type ProfileRecord,
} from '@/lib/profileMetadata';

/** The profile as it was when the form loaded; tied to the exact event and account. */
export interface ProfileSnapshot {
  pubkey: string;
  event?: NostrEvent;
  record: ProfileRecord;
}

export interface ProfileSaveInput {
  loaded: ProfileSnapshot;
  /** Values the form was pre-filled with. */
  initial: EditableProfileValues;
  /** Values currently in the form. */
  current: EditableProfileValues;
}

export interface ProfileSaveOutcome {
  /** False when the form matches the values it loaded, so nothing was published. */
  changed: boolean;
  /** True when relays held a newer profile than the one the form loaded; that version was used as the base. */
  updatedElsewhere: boolean;
  event?: NostrEvent;
}

function toSnapshot(pubkey: string, event: NostrEvent | undefined): ProfileSnapshot {
  if (!event) return { pubkey, record: {} };
  const record = parseProfileContent(event.content);
  if (!record) throw new Error("Your current profile could not be read, so nothing was published. It may be damaged; fix it with another Nostr app before editing it here.");
  return { pubkey, event, record };
}

/**
 * Load the signed-in user's kind 0 (newest event per Nostr) and save edits without ever
 * publishing a profile built only from Ostrify's fields.
 */
export function useProfileEditor() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish({
    loginError: 'Log in to edit your profile.',
    noRelayError: 'Enable a write relay before editing your profile.',
    partialTitle: 'Profile update partially delivered',
    noConfirmError: 'No write relay confirmed the profile update. A relay may still have received it; refresh before retrying.',
  });
  const queryClient = useQueryClient();
  const pubkey = user?.pubkey;

  const latest = useQuery<ProfileSnapshot>({
    queryKey: ['profile-editor', pubkey ?? ''],
    enabled: !!pubkey,
    // Always read fresh: a stale copy here could silently revert changes made in another client.
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      if (!pubkey) throw new Error('Log in to edit your profile.');
      const events = await fetchProfileEvents(nostr, pubkey);
      return toSnapshot(pubkey, newestProfile(events, pubkey));
    },
  });

  const save = useCallback(async ({ loaded, initial, current }: ProfileSaveInput): Promise<ProfileSaveOutcome> => {
    if (!pubkey) throw new Error('Log in to edit your profile.');
    if (loaded.pubkey !== pubkey) throw new Error('Your active account changed. Close this editor and open it again from the account you want to edit. Nothing was published.');

    const edits = changedProfileEdits(initial, current);
    if (!Object.keys(edits).length) return { changed: false, updatedElsewhere: false };

    // Re-read right before saving and merge onto whatever is newest now, so a change saved in
    // another client (Firewisp, Primal, ...) while this form was open is not reverted.
    let fresh: ProfileSnapshot;
    try {
      const events = await fetchProfileEvents(nostr, loaded.pubkey);
      fresh = toSnapshot(loaded.pubkey, newestProfile(events, loaded.pubkey));
    } catch (error) {
      if (error instanceof Error && /could not be read/i.test(error.message)) throw error;
      throw new Error('Could not check your current profile before saving, so nothing was published. Check your connection and try again.', { cause: error });
    }

    const updatedElsewhere = fresh.event?.id !== loaded.event?.id;
    const content = JSON.stringify(mergeProfileEdits(fresh.record, edits));
    const event = await publish({ kind: 0, content });

    // Refresh this account's profile everywhere in Ostrify.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['nostr', 'author', loaded.pubkey] }),
      queryClient.invalidateQueries({ queryKey: ['profile-editor', loaded.pubkey] }),
    ]);
    return { changed: true, updatedElsewhere, event };
  }, [pubkey, nostr, publish, queryClient]);

  return useMemo(() => ({ latest, save }), [latest, save]);
}
