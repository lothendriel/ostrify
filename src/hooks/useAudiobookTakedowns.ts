import { useEffect, useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useChatRelays } from '@/hooks/useChatRelays';
import { isBlocklistModerator, type BlocklistEntry, type BlocklistList } from '@/lib/artistBlocklist';
import { AUDIOBOOK_REPORT_LABEL } from '@/lib/audiobooks';
import {
  AUDIOBOOK_REPORT_KIND,
  audiobookReportTemplate,
  fetchTakedownLists,
  parseAudiobookReport,
  resolveTakedowns,
  setTakenDownAudiobooks,
  takedownTemplate,
  type AudiobookReport,
} from '@/lib/audiobookTakedowns';

const QUERY_ROOT = 'audiobook-takedowns';

type ListsResult = { lists: BlocklistList[]; answered: number };

function applyTakedownLists(queryClient: QueryClient, lists: BlocklistList[]): void {
  if (setTakenDownAudiobooks(resolveTakedowns(lists).keys())) {
    void queryClient.invalidateQueries({ queryKey: ['nostr-audiobooks'] });
  }
}

/** Sign an event and send it to the moderation relays. Returns how many accepted it. */
function usePublishToModerationRelays() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useChatRelays();
  return async (template: Pick<NostrEvent, 'kind' | 'content' | 'tags' | 'created_at'>): Promise<NostrEvent> => {
    if (!user) throw new Error('Log in first.');
    const event = await user.signer.signEvent(template);
    if (event.pubkey !== user.pubkey || !verifyEvent(event)) throw new Error('The signer returned an invalid event or a different account.');
    const outcomes = await Promise.allSettled(relays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(5000) })));
    if (!outcomes.some(outcome => outcome.status === 'fulfilled')) throw new Error('No relay confirmed it. It may still have arrived; check before retrying.');
    return event;
  };
}

function useTakedownListsQuery(enabled = true) {
  const { nostr } = useNostr();
  const relays = useChatRelays();
  return useQuery({
    queryKey: [QUERY_ROOT, 'lists', relays.join('|')],
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<ListsResult> => fetchTakedownLists(nostr, relays),
  });
}

/** Keeps the shared takedown store in sync with the relays. Mount once, app-wide. */
export function useAudiobookTakedownSync(): void {
  const queryClient = useQueryClient();
  const lists = useTakedownListsQuery().data?.lists;
  useEffect(() => {
    if (lists) applyTakedownLists(queryClient, lists);
  }, [lists, queryClient]);
}

/** Books currently taken down, newest first. */
export function useTakenDownAudiobooks() {
  const query = useTakedownListsQuery();
  const takenDown = useMemo(() => [...resolveTakedowns(query.data?.lists ?? [])].sort((a, b) => b[1].at - a[1].at), [query.data]);
  return { takenDown, isLoading: query.isLoading, isFetching: query.isFetching, isError: query.isError, refetch: () => void query.refetch() };
}

/** Moderator-only: take a book down or restore it by publishing the moderator's full list. */
export function useAudiobookTakedownEditor() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useChatRelays();
  const queryClient = useQueryClient();
  const publish = usePublishToModerationRelays();
  const queryKey = [QUERY_ROOT, 'lists', relays.join('|')];

  const save = useMutation({
    mutationFn: async ({ catalogId, action }: { catalogId: string; action: BlocklistEntry['action'] }) => {
      if (!user || !isBlocklistModerator(user.pubkey)) throw new Error('Only the moderators can take audiobooks down.');
      // Read the latest lists first so this write doesn't drop entries from another device.
      const { lists, answered } = await fetchTakedownLists(nostr, relays);
      if (!answered) throw new Error('No relay responded, so the takedown list could not be updated. Try again.');
      const entries = new Map(lists.find(list => list.pubkey === user.pubkey)?.entries);
      entries.set(catalogId, { action, at: Math.floor(Date.now() / 1000) });
      const event = await publish(takedownTemplate(entries));
      const updated: BlocklistList = { pubkey: user.pubkey, createdAt: event.created_at, entries };
      return [...lists.filter(list => list.pubkey !== user.pubkey), updated];
    },
    onSuccess: lists => {
      const prior = queryClient.getQueryData<ListsResult>(queryKey);
      queryClient.setQueryData<ListsResult>(queryKey, { lists, answered: prior?.answered ?? 0 });
      applyTakedownLists(queryClient, lists);
    },
  });

  return {
    canModerate: isBlocklistModerator(user?.pubkey),
    save: (catalogId: string, action: BlocklistEntry['action']) => save.mutateAsync({ catalogId, action }),
    saving: save.isPending,
  };
}

/** Send the moderators a report about an audiobook. */
export function useReportAudiobook() {
  const publish = usePublishToModerationRelays();
  return useMutation({
    mutationFn: async ({ catalogId, reason }: { catalogId: string; reason: string }) => publish(audiobookReportTemplate(catalogId, reason)),
  });
}

/** Moderator-only: recent audiobook reports, newest first. */
export function useAudiobookReports(enabled: boolean) {
  const { nostr } = useNostr();
  const relays = useChatRelays();
  return useQuery({
    queryKey: [QUERY_ROOT, 'reports', relays.join('|')],
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<AudiobookReport[]> => {
      const results = await Promise.allSettled(relays.map(relay => nostr.relay(relay).query(
        [{ kinds: [AUDIOBOOK_REPORT_KIND], '#l': [AUDIOBOOK_REPORT_LABEL], limit: 200 }],
        { signal: AbortSignal.timeout(8000) },
      )));
      if (!results.some(result => result.status === 'fulfilled')) throw new Error('No relay responded.');
      const reports = new Map<string, AudiobookReport>();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const event of result.value) {
          const report = parseAudiobookReport(event);
          if (report) reports.set(report.id, report);
        }
      }
      return [...reports.values()].sort((a, b) => b.createdAt - a.createdAt);
    },
  });
}
