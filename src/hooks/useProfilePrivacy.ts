import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { libraryReadRetryOptions, queryLibraryEvents, reconcileLibraryEvent, saveLibraryCoverage, useLibraryRevision } from '@/lib/libraryQuery';
import { outboxEventsForProfile } from '@/lib/outboxRelays';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useViewerReadRelays } from '@/hooks/useViewerReadRelays';
import { useFollowedPeople, PROFILE_SECTIONS, PROFILE_HIDDEN_TAG, type ProfileSection } from '@/hooks/useFollowedPeople';

export function useProfilePrivacy(pubkey?: string) {
  const { nostr } = useNostr();
  const client = useQueryClient();
  const { user } = useCurrentUser();
  const readRelays = useViewerReadRelays();
  const target = pubkey ?? user?.pubkey;
  const isOwner = !!user && target === user.pubkey;
  // Only the owner needs their own follow set; visitors must not fan out a query for the viewer.
  const followedPeople = useFollowedPeople({ enabled: isOwner });
  const enabled = !!target && !isOwner && readRelays.length > 0;
  const remoteKey = ['ostrify-profile-privacy', target ?? '', readRelays.join('|')];
  const revision = useLibraryRevision(target ?? '', 30000, 'ostrify-people');
  const remote = useQuery({
    queryKey: remoteKey,
    enabled,
    staleTime: 60_000,
    retry: 1,
    queryFn: async ({ signal }) => {
      if (!target) return null;
      const filters = [{ kinds: [30000], authors: [target], '#d': ['ostrify-people'], limit: 20 }];
      const timeoutSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      // The profile may publish its hidden-section list to its own write relays, not ours.
      const [result, outbox] = await Promise.all([
        queryLibraryEvents(nostr, readRelays, filters, timeoutSignal, { ...libraryReadRetryOptions(client, remoteKey), waitForAll: true }),
        outboxEventsForProfile(nostr, readRelays, target, filters, timeoutSignal),
      ]);
      saveLibraryCoverage(client, remoteKey, {
        complete: result.complete && outbox.complete,
        completedRelays: [...new Set([...result.completedRelays, ...outbox.completedRelays])],
        incompleteRelays: [...new Set([...result.incompleteRelays, ...outbox.incompleteRelays])],
      });
      const events = [...result.events, ...outbox.events];
      // A partial read cannot prove the profile is not hiding sections. Only a complete read
      // over every relay, including the profile's write relays, is treated as confirmed public;
      // total failure stays an error.
      if (!result.completedRelays.length && !outbox.completedRelays.length && !events.length) {
        throw new Error('Could not check profile privacy settings from your relays.');
      }
      const verified = result.complete && result.failedRelays.length === 0 && outbox.complete && outbox.failedRelays.length === 0;
      return {
        event: reconcileLibraryEvent(client, target, 30000, 'ostrify-people', events) ?? null,
        verified,
      };
    },
  });
  const remoteEvent = remote.data?.event;
  const remoteVerified = remote.data?.verified ?? false;
  const remoteSections = [...new Set((revision?.tags ?? remoteEvent?.tags ?? []).filter(([name, value]) => name === PROFILE_HIDDEN_TAG && PROFILE_SECTIONS.includes(value as ProfileSection)).map(([, value]) => value as ProfileSection))];
  const ownerHasData = followedPeople.data !== undefined;
  // Keep showing the owner's last known privacy settings if a background refresh fails. Visitor
  // checks stay conservative because someone else's privacy may have changed.
  const ownerError = followedPeople.isError && !ownerHasData;
  const sections = isOwner ? followedPeople.hiddenSections : remoteSections;
  const isLoading = isOwner ? followedPeople.isLoading : enabled && (remote.isLoading || !remote.isFetched);
  const isError = isOwner ? ownerError : remote.isError;
  const hasReadRelays = isOwner ? followedPeople.hasReadRelays : readRelays.length > 0;
  const privacyUnknown = isOwner
    ? !followedPeople.hasReadRelays || ownerError || (followedPeople.isPartial && !followedPeople.data)
    : !readRelays.length || remote.isError || !remote.isFetched || !remoteVerified;

  return {
    isOwner,
    hasReadRelays,
    isLoading,
    isError,
    isFetching: isOwner ? followedPeople.isFetching : remote.isFetching,
    isPartial: isOwner && followedPeople.isPartial,
    privacyUnknown,
    data: sections,
    error: isOwner ? (ownerHasData ? null : followedPeople.error) : remote.error,
    refetch: isOwner ? followedPeople.refetch : remote.refetch,
    isSaving: followedPeople.setSectionVisibility.isPending,
    saveError: followedPeople.setSectionVisibility.error,
    isHidden: (section: ProfileSection) => privacyUnknown || (sections?.includes(section) ?? false),
    setVisibility: followedPeople.setSectionVisibility,
  };
}
