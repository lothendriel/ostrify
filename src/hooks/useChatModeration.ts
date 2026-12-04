import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { verifyEvent } from 'nostr-tools';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useChatRelays } from '@/hooks/useChatRelays';
import {
  fetchModeratorLists,
  isChatModerator,
  moderatorListTemplate,
  resolveHiddenMessages,
  type ModerationAction,
  type ModeratorList,
  type ModerationViewer,
} from '@/lib/chatModeration';

type ModerateInput = { messageId: string; action: ModerationAction; reason?: string };

/**
 * Shared moderation state for Ostrify Chat. Everyone loads the hidden set from
 * the two moderators' lists; only moderators can change it.
 */
export function useChatModeration({ enabled = true, polling = false }: { enabled?: boolean; polling?: boolean } = {}) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useChatRelays();
  const queryClient = useQueryClient();
  const canModerate = isChatModerator(user?.pubkey);
  const viewer: ModerationViewer | undefined = user ? { pubkey: user.pubkey, nip44: user.signer.nip44 } : undefined;
  const queryKey = ['chat-moderation', user?.pubkey ?? 'public', relays.join('|')];

  const query = useQuery({
    queryKey,
    enabled: enabled && !!user,
    staleTime: 30_000,
    // Only while the chat panel is open, so the other moderator's changes appear without constant polling.
    refetchInterval: polling ? 60_000 : false,
    queryFn: async () => (await fetchModeratorLists(nostr, relays, viewer)).lists,
  });

  const hidden = useMemo(() => resolveHiddenMessages(query.data ?? []), [query.data]);

  const moderate = useMutation({
    mutationFn: async ({ messageId, action, reason }: ModerateInput) => {
      if (!user || !canModerate || !viewer) throw new Error('Only chat moderators can hide or restore messages.');
      // Read the latest list first so this write doesn't drop entries from another device.
      const { lists, answered } = await fetchModeratorLists(nostr, relays, viewer);
      if (!answered) throw new Error('No chat relay responded, so the moderation list could not be updated. Try again.');
      const own = lists.find(list => list.pubkey === user.pubkey);
      const entries = new Map(own?.entries);
      const reasons = new Map(own?.reasons);
      entries.set(messageId, { action, at: Math.floor(Date.now() / 1000) });
      const trimmed = reason?.trim();
      if (action === 'hide' && trimmed) reasons.set(messageId, trimmed.slice(0, 280));
      else reasons.delete(messageId);

      const template = await moderatorListTemplate(entries, reasons, viewer);
      const event = await user.signer.signEvent(template);
      if (event.pubkey !== user.pubkey || !verifyEvent(event)) throw new Error('The signer returned an invalid event or a different account.');
      const outcomes = await Promise.allSettled(relays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(5000) })));
      const accepted = outcomes.filter(outcome => outcome.status === 'fulfilled').length;
      if (!accepted) throw new Error('No chat relay confirmed the change. It may still have arrived; check before retrying.');
      const list: ModeratorList = { pubkey: user.pubkey, createdAt: event.created_at, entries, reasons };
      return { list, accepted, total: relays.length };
    },
    onSuccess: ({ list }) => {
      queryClient.setQueryData<ModeratorList[]>(queryKey, prior => [...(prior ?? []).filter(item => item.pubkey !== list.pubkey), list]);
    },
  });

  return {
    canModerate,
    hidden,
    moderate: (input: ModerateInput) => moderate.mutateAsync(input),
    moderating: moderate.isPending,
  };
}
