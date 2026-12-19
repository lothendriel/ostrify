import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { finalizeEvent, generateSecretKey, getEventHash, nip19, nip44, verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { newestEventForCoordinate } from '@/lib/libraryQuery';
import { FRIEND_MESSAGE_TAG, hasWrapFailure, PLAYLIST_INVITE_TAG, rememberWrapFailure, rememberWrapLabel, ROOM_INVITE_TAG, wrapLedgerFor } from '@/lib/wrapLedger';

const APP_TAG = FRIEND_MESSAGE_TAG;
const HEX = /^[0-9a-f]{64}$/;
type Action = 'request' | 'accept' | 'decline' | 'remove';
interface Message { id: string; from: string; to: string; token: string; action: Action; created_at: number }
interface Rumor { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string }
type UnwrapResult =
  | { status: 'processed'; message: Message | null; remember: 'friend-message' | 'other' | null }
  | { status: 'retry' };
const MAX_PROCESSED_WRAP_IDS = 1500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isTags(value: unknown): value is string[][] {
  return Array.isArray(value) && value.every(tag => Array.isArray(tag) && tag.length > 0 && tag.every(item => typeof item === 'string'));
}

function isEventFields(value: unknown): value is Record<string, unknown> & { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string } {
  return isRecord(value)
    && Object.keys(value).every(key => ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'].includes(key))
    && typeof value.id === 'string' && HEX.test(value.id)
    && typeof value.pubkey === 'string' && HEX.test(value.pubkey)
    && isSafeTimestamp(value.created_at)
    && typeof value.kind === 'number' && Number.isInteger(value.kind) && value.kind >= 0 && value.kind <= 65535
    && isTags(value.tags)
    && typeof value.content === 'string';
}

function isAction(value: string | undefined): value is Action {
  return value === 'request' || value === 'accept' || value === 'decline' || value === 'remove';
}

async function inboxRelays(nostr: ReturnType<typeof useNostr>['nostr'], pubkey: string, signal: AbortSignal): Promise<string[]> {
  const events = await nostr.query([{ kinds: [10050], authors: [pubkey], limit: 10 }], { signal });
  const newest = newestEventForCoordinate(events, pubkey, 10050);
  return [...new Set((newest?.tags ?? []).filter(([name]) => name === 'relay').map(([, url]) => {
    try { const parsed = new URL(url); return parsed.protocol === 'wss:' && !parsed.username && !parsed.password ? parsed.href : ''; } catch { return ''; }
  }).filter(Boolean))].slice(0, 5);
}

function randomTime() { return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 172800); }

/** Standard NIP-17 kind-14 message with private protocol tags inside the encrypted rumor. */
async function wrapMessage(user: NonNullable<ReturnType<typeof useCurrentUser>['user']>, rumor: Rumor, recipient: string): Promise<NostrEvent> {
  if (!user.signer.nip44) throw new Error('Your signer must support NIP-44 private messages.');
  const content = await user.signer.nip44.encrypt(recipient, JSON.stringify(rumor));
  const seal = await user.signer.signEvent({ kind: 13, content, created_at: randomTime(), tags: [] });
  const key = generateSecretKey();
  const ciphertext = nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(key, recipient));
  return finalizeEvent({ kind: 1059, created_at: randomTime(), tags: [['p', recipient]], content: ciphertext }, key);
}

function isRumor(value: unknown): value is Rumor {
  return isEventFields(value) && value.kind === 14 && !('sig' in value);
}

function isSignedEvent(value: unknown): value is NostrEvent {
  return isEventFields(value)
    && typeof value.sig === 'string'
    && /^[0-9a-f]{128}$/.test(value.sig);
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

async function unwrapMessage(
  user: NonNullable<ReturnType<typeof useCurrentUser>['user']>,
  wrap: NostrEvent,
): Promise<UnwrapResult> {
  // Shapes that never reach the signer: nothing to remember, since opening them costs nothing.
  if (!user.signer.nip44
    || !isSignedEvent(wrap)
    || wrap.kind !== 1059
    || !verifyEvent(wrap)) return { status: 'processed', message: null, remember: null };

  const recipientTags = wrap.tags.filter(([name]) => name === 'p');
  if (recipientTags.length !== 1
    || (recipientTags[0].length !== 2 && recipientTags[0].length !== 3)
    || !HEX.test(recipientTags[0][1])
    || recipientTags[0][1] !== user.pubkey) return { status: 'processed', message: null, remember: null };

  let sealValue: unknown;
  try {
    sealValue = await user.signer.nip44.decrypt(wrap.pubkey, wrap.content).then(parseJson);
  } catch {
    // A signer failure may be temporary or require user interaction. Don't cache it;
    // the next inbox refresh should be able to retry this wrap.
    return { status: 'retry' };
  }
  if (!isSignedEvent(sealValue)
    || sealValue.kind !== 13
    || sealValue.tags.length !== 0
    || !verifyEvent(sealValue)) return { status: 'processed', message: null, remember: 'other' };

  let rumorValue: unknown;
  try {
    rumorValue = await user.signer.nip44.decrypt(sealValue.pubkey, sealValue.content).then(parseJson);
  } catch {
    return { status: 'retry' };
  }
  if (!isRumor(rumorValue)
    || rumorValue.pubkey !== sealValue.pubkey
    || getEventHash(rumorValue) !== rumorValue.id) return { status: 'processed', message: null, remember: 'other' };

  // A room invite is left for the rooms inbox to open and save, so its room is not lost when this
  // inbox happens to read the message first.
  if (rumorValue.tags.some(([name]) => name === ROOM_INVITE_TAG)) return { status: 'processed', message: null, remember: null };
  // A collaborative playlist invite is left for the playlist invite scanner, which keeps it on device.
  if (rumorValue.tags.some(([name]) => name === PLAYLIST_INVITE_TAG)) return { status: 'processed', message: null, remember: null };

  const recipientTagsInRumor = rumorValue.tags.filter(([name]) => name === 'p');
  const appTags = rumorValue.tags.filter(([name]) => name === APP_TAG);
  const notAFriendMessage = { status: 'processed' as const, message: null, remember: 'other' as const };
  if (recipientTagsInRumor.length !== 1
    || (recipientTagsInRumor[0].length !== 2 && recipientTagsInRumor[0].length !== 3)
    || !HEX.test(recipientTagsInRumor[0][1])
    || appTags.length !== 1
    || appTags[0].length !== 3) return notAFriendMessage;

  const recipient = recipientTagsInRumor[0][1];
  const action = appTags[0][1];
  const token = appTags[0][2];
  if (!HEX.test(rumorValue.pubkey)
    || !isAction(action)
    || !/^[0-9a-f]{32}$/.test(token)
    || (rumorValue.pubkey !== user.pubkey && recipient !== user.pubkey)) return notAFriendMessage;

  return {
    status: 'processed',
    remember: 'friend-message',
    message: { id: rumorValue.id, from: rumorValue.pubkey, to: recipient, token, action, created_at: rumorValue.created_at },
  };
}

function derive(messages: Message[], me: string) {
  const byId = new Map(messages.map(m => [m.id, m]));
  const sorted = [...byId.values()].sort((a, b) => a.created_at - b.created_at || (a.action === 'request' ? -1 : b.action === 'request' ? 1 : a.id.localeCompare(b.id)));
  const requests = new Map<string, Message>();
  const accepted = new Map<string, { pubkey: string; at: number }>();
  const incoming: Message[] = [];
  const outgoing: Message[] = [];
  for (const message of sorted) {
    if (message.action === 'request') requests.set(message.token, message);
    else if (message.action === 'accept') {
      const request = requests.get(message.token);
      if (request && request.from === message.to && request.to === message.from) {
        const peer = message.from === me ? message.to : message.from;
        accepted.set(peer, { pubkey: peer, at: message.created_at });
      }
    } else if (message.action === 'remove') {
      const peer = message.from === me ? message.to : message.from;
      accepted.delete(peer);
    }
  }
  for (const request of requests.values()) {
    if (request.to !== me) continue;
    const resolved = sorted.some(m => m.token === request.token && m.from === me && m.to === request.from && ['accept', 'decline'].includes(m.action));
    if (!resolved && !accepted.has(request.from)) incoming.push(request);
  }
  for (const request of requests.values()) {
    if (request.from !== me) continue;
    const resolved = sorted.some(m => m.token === request.token && m.from === request.to && m.to === me && ['accept', 'decline'].includes(m.action));
    const removed = sorted.some(m => m.action === 'remove' && ((m.from === me && m.to === request.to) || (m.to === me && m.from === request.to)) && m.created_at >= request.created_at);
    if (!resolved && !removed && !accepted.has(request.to)) outgoing.push(request);
  }
  return { friends: [...accepted.values()], incoming: incoming.reverse(), outgoing: outgoing.reverse() };
}

export function useFriends() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const key = ['ostrify-friends', user?.pubkey ?? ''];
  const query = useQuery({
    queryKey: key,
    enabled: !!user,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    retry: 1,
    refetchInterval: 30000,
    queryFn: async ({ signal }) => {
      if (!user?.signer.nip44) throw new Error('Your signer must support NIP-44 to use private invitations.');
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
      const relays = await inboxRelays(nostr, user.pubkey, timeout);
      if (!relays.length) throw new Error('Set up NIP-17 DM relays in your Nostr messaging app before using Ostrify friends.');
      const events = await nostr.group(relays).query([{ kinds: [1059], '#p': [user.pubkey], limit: 500 }], { signal: timeout });
      const cached = queryClient.getQueryData<Message[]>(['ostrify-friend-messages', user.pubkey]) ?? [];
      const seen = new Set(cached.map(message => message.id));
      const messages: Message[] = [...cached];
      const processedWrapIds = new Set(
        (queryClient.getQueryData<string[]>(['ostrify-friend-wrap-ids', user.pubkey]) ?? []).filter(id => HEX.test(id)),
      );
      // What either inbox already learned about a wrap: only the classification is stored, never contents.
      const ledger = wrapLedgerFor(user.pubkey);
      // Signer requests can be interactive; do not decrypt hundreds in parallel.
      for (const event of events) {
        if (signal.aborted) break;
        if (processedWrapIds.has(event.id)) continue;
        // A wrap already opened by either inbox that is not a friend message is skipped. Friend
        // messages are still opened once per load, because their contents stay in memory only.
        const known = ledger.get(event.id)?.label;
        if (known === 'other' || known === 'room-invite' || known === 'playlist-invite') continue;
        // The signer could not open this wrap this session. Do not ask again automatically.
        if (hasWrapFailure(user.pubkey, event.id)) continue;
        const result = await unwrapMessage(user, event);
        if (result.status === 'retry') {
          rememberWrapFailure(user.pubkey, event.id, event.pubkey);
          continue;
        }
        processedWrapIds.add(event.id);
        if (result.remember) {
          rememberWrapLabel(user.pubkey, { id: event.id, label: result.remember, author: event.pubkey });
        }
        if (result.message && !seen.has(result.message.id)) {
          seen.add(result.message.id);
          messages.push(result.message);
        }
      }
      queryClient.setQueryData(['ostrify-friend-wrap-ids', user.pubkey], [...processedWrapIds].slice(-MAX_PROCESSED_WRAP_IDS));
      queryClient.setQueryData(['ostrify-friend-messages', user.pubkey], messages);
      return derive(messages, user.pubkey);
    },
  });
  const send = useMutation({
    mutationFn: async ({ peer, action, token }: { peer: string; action: Action; token?: string }) => {
      if (!user || !user.signer.nip44) throw new Error('Log in with a signer that supports NIP-44.');
      if (!HEX.test(peer) || peer === user.pubkey) throw new Error('Enter another person’s valid Nostr public key.');
      const timeout = AbortSignal.timeout(12000);
      const [recipientRelays, ownRelays] = await Promise.all([inboxRelays(nostr, peer, timeout), inboxRelays(nostr, user.pubkey, timeout)]);
      if (!recipientRelays.length) throw new Error('This person has not published a NIP-17 DM relay list. They need to set one up before receiving an invitation.');
      if (!ownRelays.length) throw new Error('Set up your NIP-17 DM relays first so invitations and replies can be recovered.');
      const requestToken = token ?? crypto.randomUUID().replaceAll('-', '');
      if (!/^[0-9a-f]{32}$/.test(requestToken)) throw new Error('Invalid invitation.');
      const appUrl = 'https://ostrify.studio314.us';
      const profileUrl = `${appUrl}/${nip19.npubEncode(user.pubkey)}?invite=1`;
      const content = action === 'request' ? `I’d like to connect with you on Ostrify! Visit my profile to review my friend request: ${profileUrl}` : action === 'accept' ? `I accepted your Ostrify friend request! Visit ${appUrl}/friends` : action === 'decline' ? 'I declined your Ostrify friend request.' : 'I removed our Ostrify friendship.';
      const unsigned = { kind: 14, pubkey: user.pubkey, created_at: Math.floor(Date.now() / 1000), content, tags: [['p', peer], [APP_TAG, action, requestToken]] };
      const rumor: Rumor = { ...unsigned, id: getEventHash(unsigned) };
      const recipientWrap = await wrapMessage(user, rumor, peer);
      const selfWrap = await wrapMessage(user, rumor, user.pubkey);
      // At least one recipient and one own inbox must acknowledge their copy.
      await Promise.any(recipientRelays.map(url => nostr.relay(url).event(recipientWrap, { signal: AbortSignal.timeout(8000) })));
      try { await Promise.any(ownRelays.map(url => nostr.relay(url).event(selfWrap, { signal: AbortSignal.timeout(8000) }))); }
      catch { throw new Error('Message sent, but your own DM relays did not save a copy. Check your DM relay settings before retrying.'); }
      const messages = queryClient.getQueryData<Message[]>(['ostrify-friend-messages', user.pubkey]) ?? [];
      queryClient.setQueryData(['ostrify-friend-messages', user.pubkey], [...messages, { id: rumor.id, from: user.pubkey, to: peer, token: requestToken, action, created_at: rumor.created_at }]);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  return { ...query, send };
}

export function useNostrFollows() {
  const { nostr } = useNostr(); const { user } = useCurrentUser();
  return useQuery({ queryKey: ['friend-invite-follows', user?.pubkey], enabled: !!user,
    queryFn: async ({ signal }) => {
      if (!user) return [] as string[];
      const events = await nostr.query([{ kinds: [3], authors: [user.pubkey], limit: 5 }], { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      const latest = newestEventForCoordinate(events, user.pubkey, 3);
      return [...new Set((latest?.tags ?? []).filter(([n, p]) => n === 'p' && HEX.test(p)).map(([, p]) => p))].slice(0, 200);
    },
  });
}
