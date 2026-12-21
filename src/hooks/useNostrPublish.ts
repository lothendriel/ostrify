import { useNostr } from "@nostrify/react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";

import { useCurrentUser } from "./useCurrentUser";
import { useAppContext } from "./useAppContext";
import { useToast } from "./useToast";
import { getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
import { withMentionTags } from "@/lib/mentions";

import type { NostrEvent } from "@nostrify/nostrify";

type EventTemplate = Pick<NostrEvent, 'kind' | 'content'> &
  Partial<Pick<NostrEvent, 'tags' | 'created_at'>>;

export function useNostrPublish(): UseMutationResult<
  NostrEvent,
  Error,
  EventTemplate
> {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();

  return useMutation({
    mutationFn: async (t: EventTemplate) => {
      if (user) {
        // Notes that mention a profile by npub/nprofile also get a p tag, so the mentioned person is notified by every client.
        const tags = t.kind === 1 ? withMentionTags(t.content ?? "", t.tags ?? [], user.pubkey) : (t.tags ?? []);

        const { hostname } = location;
        const isLocalhost = hostname === "localhost" || hostname.endsWith(".localhost");
        const isIpAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");

        // Add the client tag if it doesn't exist
        if (location.protocol === "https:" && !isLocalhost && !isIpAddress && !tags.some(([name]) => name === "client")) {
          tags.push(["client", location.hostname]);
        }

        const event = await user.signer.signEvent({
          kind: t.kind,
          content: t.content ?? "",
          tags,
          created_at: t.created_at ?? Math.floor(Date.now() / 1000),
        });

        await nostr.event(event, { signal: AbortSignal.timeout(5000) });
        return event;
      } else {
        throw new Error("User is not logged in");
      }
    },
    onError: (error) => {
      console.error("Failed to publish event:", error);
    },
    onSuccess: (data) => {
      console.log("Event published successfully:", data);
    },
  });
}

interface LibraryPublishOptions {
  /** Error shown when nobody is logged in. */
  loginError?: string;
  /** Error shown when no write relay is enabled. */
  noRelayError?: string;
  /** Toast title when only some write relays accepted the event. */
  partialTitle?: string;
  /** Error shown when no write relay accepted the event. */
  noConfirmError?: string;
}

/** Publish library updates to each configured write relay and report partial delivery. */
export function useLibraryPublish(options: LibraryPublishOptions = {}) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { toast } = useToast();

  const publish = async (template: EventTemplate): Promise<NostrEvent> => {
    if (!user) throw new Error(options.loginError ?? 'Log in to change your library.');
    const excluded = new Set(config.excludedUserRelays.write.map(normalizeRelayAddress));
    // App write relays, plus the account's own NIP-65 write relays (NIP-65: publish to the author's write relays).
    const appWriteRelays = config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url);
    const userWriteRelays = getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user.pubkey, 'write', config.excludedUserRelays, 'write');
    const relays = [...new Set([...appWriteRelays, ...userWriteRelays])];
    if (!relays.length) throw new Error(options.noRelayError ?? 'Enable a write relay before changing your library.');
    const tags = (template.tags ?? []).map(tag => [...tag]);
    const { hostname, protocol } = location;
    const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost');
    const isIpAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith('[');
    if (protocol === 'https:' && !isLocalhost && !isIpAddress && !tags.some(([name]) => name === 'client')) tags.push(['client', hostname]);
    const event = await user.signer.signEvent({ kind: template.kind, content: template.content ?? '', tags, created_at: template.created_at ?? Math.floor(Date.now() / 1000) });
    if (event.pubkey !== user.pubkey) throw new Error('The signer returned a different account. No update was published; check your signer and try again.');
    const outcomes = await Promise.allSettled(relays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(5000) })));
    const accepted = outcomes.filter(result => result.status === 'fulfilled').length;
    if (!accepted) throw new Error(options.noConfirmError ?? 'No write relay confirmed the update. A relay may still have received it; refresh your library before retrying.');
    if (accepted < relays.length) toast({ title: options.partialTitle ?? 'Library update partially delivered', description: `${accepted} of ${relays.length} write relays accepted the update. Other relays may still have an older version.` });
    return event;
  };

  return { mutateAsync: publish };
}
