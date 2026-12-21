import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryLibraryEvents, reconcileLibraryEvent, useLibraryRevision } from '@/lib/libraryQuery';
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
  const revision = useLibraryRevision(target ?? '', 30000, 'ostrify-people');
  const remote = useQuery({
    queryKey: ['ostrify-profile-privacy', target ?? '', readRelays.join('|')],
    enabled,
    staleTime: 60_000,
    retry: 1,
    queryFn: async ({ signal }) => {
      if (!target) return null;
      const filters = [{ kinds: [30000], authors: [target], '#d': ['ostrify-people'], limit: 20 }];
      const timeoutSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      // The profile may publish its hidden-section list to its own write relays, not ours.
      const [result, outbox] = await Promise.all([
        queryLibraryEvents(nostr, readRelays, filters, timeoutSignal, { waitForAll: true }),
        outboxEventsForProfile(nostr, readRelays, target, filters, timeoutSignal),
      ]);
      const events = [...result.events, ...outbox];
      if (!result.completedRelays.length && !events.length) throw new Error('Could not check profile privacy settings from your relays.');
      return reconcileLibraryEvent(client, target, 30000, 'ostrify-people', events) ?? null;
    },
  });
  const remoteSections = [...new Set((revision?.tags ?? remote.data?.tags ?? []).filter(([name, value]) => name === PROFILE_HIDDEN_TAG && PROFILE_SECTIONS.includes(value as ProfileSection)).map(([, value]) => value as ProfileSection))];
  const sections = isOwner ? followedPeople.hiddenSections : remoteSections;
  const isLoading = isOwner ? followedPeople.isLoading : enabled && (remote.isLoading || !remote.isFetched);
  const isError = isOwner ? followedPeople.isError : remote.isError;
  const hasReadRelays = isOwner ? followedPeople.hasReadRelays : readRelays.length > 0;
  const privacyUnknown = isOwner
    ? !followedPeople.hasReadRelays || followedPeople.isError || (followedPeople.isPartial && !followedPeople.data)
    : !readRelays.length || remote.isError || !remote.isFetched;

  return {
    isOwner,
    hasReadRelays,
    isLoading,
    isError,
    isFetching: isOwner ? followedPeople.isFetching : remote.isFetching,
    isPartial: isOwner && followedPeople.isPartial,
    privacyUnknown,
    data: sections,
    error: isOwner ? followedPeople.error : remote.error,
    refetch: isOwner ? followedPeople.refetch : remote.refetch,
    isSaving: followedPeople.setSectionVisibility.isPending,
    saveError: followedPeople.setSectionVisibility.error,
    isHidden: (section: ProfileSection) => privacyUnknown || (sections?.includes(section) ?? false),
    setVisibility: followedPeople.setSectionVisibility,
  };
}
