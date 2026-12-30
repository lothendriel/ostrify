import { useEffect, useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { finalizeEvent, generateSecretKey, getEventHash, nip44, verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useChatRelays } from '@/hooks/useChatRelays';
import { useModerationRelays } from '@/hooks/useModerationRelays';
import { isBlocklistModerator, BLOCKLIST_MODERATOR_PUBKEYS, type BlocklistEntry, type BlocklistList } from '@/lib/artistBlocklist';
import { audiobookReportFromRumor, audiobookReportRumorFields, fetchTakedownLists, resolveTakedowns, setTakenDownAudiobooks, takedownTemplate, type AudiobookReport } from '@/lib/audiobookTakedowns';
import { hasWrapFailure, readRumor, readSeal, rememberWrapFailure, rememberWrapLabel, wrapLedgerFor } from '@/lib/wrapLedger';
import { queryLibraryEvents } from '@/lib/libraryQuery';
import { activateModerationRelayRetries, isAbortError, publishModerationEvent } from '@/lib/moderationRelayDelivery';

const QUERY_ROOT = 'audiobook-takedowns';
/** Wraps fetched per page when scanning the moderator inbox for reports. */
const WRAP_PAGE_SIZE = 100;
/** Hard ceiling on wraps examined per query, so a huge inbox can't stall the page. */
const WRAP_SCAN_LIMIT = 500;
/** Stop scanning once this many reports are found; older reports are still reachable via refetch. */
const WRAP_REPORT_TARGET = 50;
// Re-query the same window this many times when a page comes back incomplete.
const WRAP_EMPTY_RETRIES = 3;

type ListsResult = { lists: BlocklistList[]; answered: number; covered: number; fresh: number; total: number };

function applyTakedownLists(queryClient: QueryClient, lists: BlocklistList[]): void {
  if (setTakenDownAudiobooks(resolveTakedowns(lists).keys())) {
    void queryClient.invalidateQueries({ queryKey: ['nostr-audiobooks'] });
  }
}

function randomTime(): number {
  return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 172800);
}

/** Sign an event and send it to the moderation relays. Returns how many accepted it. */
function usePublishToModerationRelays() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useModerationRelays();
  return async (template: Pick<NostrEvent, 'kind' | 'content' | 'tags' | 'created_at'>): Promise<NostrEvent> => {
    if (!user) throw new Error('Log in first.');
    let event;
    try {
      event = await user.signer.signEvent(template);
    } catch (error) {
      if (isAbortError(error)) throw new Error('Your signer did not answer in time. Make sure your signer is connected and approve the request, then try again.', { cause: error });
      throw error;
    }
    if (event.pubkey !== user.pubkey || !verifyEvent(event)) throw new Error('The signer returned an invalid event or a different account.');
    await publishModerationEvent(nostr, relays, event);
    return event;
  };
}

function useTakedownListsQuery(enabled = true) {
  const { nostr } = useNostr();
  const relays = useModerationRelays();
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
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const result = useTakedownListsQuery().data;
  useEffect(() => {
    activateModerationRelayRetries(nostr);
  }, [nostr]);
  useEffect(() => {
    // A relay outage must not clear the store: when no relay answered the lists are
    // empty, and applying them would reopen every taken-down book until relays recover.
    // A single unreachable relay must not stop the remaining relays' lists from applying.
    if (result && result.covered > 0) applyTakedownLists(queryClient, result.lists);
  }, [result, queryClient]);
}

/** Books currently taken down, newest first. */
export function useTakenDownAudiobooks() {
  const query = useTakedownListsQuery();
  const takenDown = useMemo(() => [...resolveTakedowns(query.data?.lists ?? [])].sort((a, b) => b[1].at - a[1].at), [query.data]);
  const partialCoverage = query.data !== undefined && query.data.covered > 0 && query.data.covered < query.data.total;
  return { takenDown, isLoading: query.isLoading, isFetching: query.isFetching, isError: query.isError || (query.data !== undefined && query.data.covered === 0), partialCoverage, refetch: () => void query.refetch() };
}


/** Moderator-only: take a book down or restore it by publishing the moderator's full list. */
export function useAudiobookTakedownEditor() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useModerationRelays();
  const queryClient = useQueryClient();
  const publish = usePublishToModerationRelays();
  const queryKey = [QUERY_ROOT, 'lists', relays.join('|')];

  const save = useMutation({
    mutationFn: async ({ catalogId, action }: { catalogId: string; action: BlocklistEntry['action'] }) => {
      if (!user || !isBlocklistModerator(user.pubkey)) throw new Error('Only the moderators can take audiobooks down.');
      // Read the latest lists first so this write doesn't drop entries from another device.
      // Use the relays that answered (plus fresh cache data); one unreachable relay must not
      // prevent a moderator from taking a book down.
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
      queryClient.setQueryData<ListsResult>(queryKey, { lists, answered: prior?.answered ?? 0, covered: prior?.covered ?? 0, fresh: prior?.fresh ?? 0, total: prior?.total ?? relays.length });
      applyTakedownLists(queryClient, lists);
    },
  });

  return {
    canModerate: isBlocklistModerator(user?.pubkey),
    save: (catalogId: string, action: BlocklistEntry['action']) => save.mutateAsync({ catalogId, action }),
    saving: save.isPending,
  };
}

/** Moderators' NIP-17 DM relays, resolved from their kind-10050 lists. */
async function moderatorDmRelays(nostr: ReturnType<typeof useNostr>['nostr'], readRelays: string[], signal: AbortSignal): Promise<string[]> {
  const events = (await queryLibraryEvents(nostr, readRelays, [{ kinds: [10050], authors: [...BLOCKLIST_MODERATOR_PUBKEYS], limit: 10 }], signal, { waitForAll: true })).events;
  const urls = new Set<string>();
  for (const event of events) {
    for (const [, url] of event.tags.filter(([name]) => name === 'relay')) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'wss:' && !parsed.username && !parsed.password) urls.add(parsed.href);
      } catch { /* skip malformed */ }
    }
  }
  return [...urls].slice(0, 8);
}


/** Send the moderators a private NIP-17 report about an audiobook. */
export function useReportAudiobook() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const chatRelays = useChatRelays();
  return useMutation({
    mutationFn: async ({ catalogId, reason }: { catalogId: string; reason: string }) => {
      if (!user) throw new Error('Log in first.');
      if (!user.signer.nip44) throw new Error('Your signer must support NIP-44 to send reports.');
      const { content, tags } = audiobookReportRumorFields(catalogId, reason);
      const unsigned = { kind: 14, pubkey: user.pubkey, created_at: randomTime(), content, tags };
      const rumor = { ...unsigned, id: getEventHash(unsigned) };

      const readRelays = chatRelays;
      const signal = AbortSignal.timeout(12000);
      const dmRelays = await moderatorDmRelays(nostr, readRelays, signal);
      if (dmRelays.length === 0) throw new Error('The moderators have not published DM relays, so the report cannot be delivered.');

      let delivered = 0;
      for (const moderator of BLOCKLIST_MODERATOR_PUBKEYS) {
        const sealedContent = await user.signer.nip44.encrypt(moderator, JSON.stringify(rumor));
        const seal = await user.signer.signEvent({ kind: 13, content: sealedContent, created_at: randomTime(), tags: [] });
        const wrapKey = generateSecretKey();
        const ciphertext = nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wrapKey, moderator));
        const wrap = finalizeEvent({ kind: 1059, created_at: randomTime(), tags: [['p', moderator]], content: ciphertext }, wrapKey);
        const outcomes = await Promise.allSettled(dmRelays.map(url => nostr.relay(url).event(wrap, { signal: AbortSignal.timeout(8000) })));
        if (outcomes.some(outcome => outcome.status === 'fulfilled')) delivered++;
      }
      if (delivered === 0) throw new Error('No moderator DM relay accepted the report.');
      return rumor.id;
    },
  });
}


/** Decrypt one gift wrap and return its audiobook report, if it carries one. */
async function decryptWrapReport(
  user: NonNullable<ReturnType<typeof useCurrentUser>['user']>,
  wrap: NostrEvent,
): Promise<AudiobookReport | undefined> {
  const ledger = wrapLedgerFor(user.pubkey);
  const known = ledger.get(wrap.id);
  if (known && known.label !== 'audiobook-report') return undefined;
  if (hasWrapFailure(user.pubkey, wrap.id)) return undefined;

  let sealJson: string;
  try {
    sealJson = await user.signer.nip44!.decrypt(wrap.pubkey, wrap.content);
  } catch {
    rememberWrapFailure(user.pubkey, wrap.id, wrap.pubkey);
    return undefined;
  }
  const seal = readSeal(sealJson);
  if (!seal) {
    rememberWrapLabel(user.pubkey, { id: wrap.id, label: 'other', author: wrap.pubkey });
    return undefined;
  }
  let rumorJson: string;
  try {
    rumorJson = await user.signer.nip44!.decrypt(seal.pubkey, seal.content);
  } catch {
    rememberWrapFailure(user.pubkey, wrap.id, wrap.pubkey);
    return undefined;
  }
  const rumor = readRumor(rumorJson, seal.pubkey);
  const report = rumor ? audiobookReportFromRumor(rumor) : undefined;
  if (report) {
    rememberWrapLabel(user.pubkey, { id: wrap.id, label: 'audiobook-report', author: wrap.pubkey });
  } else {
    rememberWrapLabel(user.pubkey, { id: wrap.id, label: 'other', author: wrap.pubkey });
  }
  return report;
}

/** Moderator-only: recent audiobook reports, newest first, decrypted from gift wraps. */
export function useAudiobookReports(enabled: boolean) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useChatRelays();
  const queryKey = [QUERY_ROOT, 'reports', relays.join('|'), user?.pubkey ?? ''];
  return useQuery({
    queryKey,
    enabled: enabled && !!user?.signer.nip44,
    staleTime: 30_000,
    queryFn: async ({ signal }): Promise<{ reports: AudiobookReport[]; incomplete: boolean }> => {
      if (!user?.signer.nip44) return { reports: [], incomplete: false };
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
      const dmRelays = await moderatorDmRelays(nostr, relays, timeout);
      if (dmRelays.length === 0) throw new Error('The moderators have not published DM relays.');

      const reports = new Map<string, AudiobookReport>();
      let until: number | undefined;
      let scanned = 0;

      // Page backwards through the wrap inbox until we have enough reports or hit the scan ceiling.
      // The wrap ledger skips already-classified non-reports, so repeat queries are cheap.
      // A short page only means "end of inbox" when every relay finished (EOSE); a partial
      // response from a slow relay must not stop the scan early and hide older reports.
      let sawIncomplete = false;
      // `until` is the paging cursor set from the oldest wrap seen. When a page comes back
      // incomplete (some relays did not finish), we re-query the same window a bounded number
      // of times so slow relays get another chance to return their events. We never move the
      // cursor backward on a retry, so no window of reports is skipped.
      let retriesLeft = WRAP_EMPTY_RETRIES;
      while (scanned < WRAP_SCAN_LIMIT && reports.size < WRAP_REPORT_TARGET) {
        if (signal.aborted) break;
        const filter: { kinds: number[]; '#p': string[]; limit: number; until?: number } = {
          kinds: [1059],
          '#p': [user.pubkey],
          limit: WRAP_PAGE_SIZE,
          ...(until === undefined ? {} : { until }),
        };
        const result = await queryLibraryEvents(nostr, dmRelays, [filter], timeout, { waitForAll: true });
        const page = result.events
          .filter(wrap => verifyEvent(wrap))
          .sort((left, right) => right.created_at - left.created_at);
        if (!result.complete) sawIncomplete = true;
        // An empty page only proves the inbox is empty when every relay finished. A partial
        // response may just mean the relays that answered had nothing in this window, so we
        // retry the same window a few times before giving up.
        if (page.length === 0) {
          if (result.complete || retriesLeft <= 0) break;
          retriesLeft--;
          continue;
        }
        retriesLeft = WRAP_EMPTY_RETRIES;

        for (const wrap of page) {
          if (signal.aborted) break;
          scanned++;
          const report = await decryptWrapReport(user, wrap);
          if (report) reports.set(report.id, report);
        }

        // Only a complete short page proves we've reached the end of the inbox.
        if (page.length < WRAP_PAGE_SIZE && result.complete) break;
        const oldest = Math.min(...page.map(wrap => wrap.created_at));
        if (!Number.isFinite(oldest) || oldest <= 0 || (until !== undefined && oldest >= until)) break;
        until = oldest - 1;
      }

      return { reports: [...reports.values()].sort((a, b) => b.createdAt - a.createdAt), incomplete: sawIncomplete };
    },
  });
}
