import { afterEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrToolsEvent } from 'nostr-tools';
import { NUser } from '@nostrify/react/login';
import type { PaymentRecipient } from '@/hooks/usePaymentMethod';
import { requestStreamTipInvoice } from '@/lib/streamSats';
import { buildBolt11, sha256Hex } from '@/test/bolt11Fixture';

const METADATA = '[["text/plain","Host"]]';
const CALLBACK = 'https://pay.example/cb';
const PAY_REQUEST = {
  tag: 'payRequest',
  callback: CALLBACK,
  minSendable: 1000,
  maxSendable: 100_000_000,
  metadata: METADATA,
  commentAllowed: 0,
  allowsNostr: true,
  nostrPubkey: 'f'.repeat(64),
} as const;

const USER_SECRET = generateSecretKey();
const USER = getPublicKey(USER_SECRET);
const user = new NUser('nsec', USER, {
  getPublicKey: async () => USER,
  signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, USER_SECRET),
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function recipientFor(pubkey: string): PaymentRecipient {
  return {
    pubkey,
    name: 'Host',
    source: { lud16: 'host@pay.example' },
    params: { ...PAY_REQUEST },
  };
}

async function captureRequest(event: NostrToolsEvent, recipientPubkey: string) {
  const callbackUrls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://pay.example/.well-known/lnurlp/')) return jsonResponse(PAY_REQUEST);
    callbackUrls.push(url);
    const callback = new URL(url);
    const nostr = callback.searchParams.get('nostr');
    const descriptionHash = sha256Hex(nostr ?? METADATA);
    const pr = buildBolt11({ hrp: 'lnbc1u', paymentHash: 'aa'.repeat(32), descriptionHash });
    return jsonResponse({ pr });
  }));

  const result = await requestStreamTipInvoice({
    recipient: recipientFor(recipientPubkey),
    event,
    amountMsat: 100_000,
    relays: ['wss://relay.example'],
    canAttachZap: true,
    user,
    signal: new AbortController().signal,
    shouldContinue: () => true,
  });
  return { result, callbackUrl: new URL(callbackUrls[0]) };
}

function streamEvent(authorSecret: Uint8Array, tags: string[][]): NostrToolsEvent {
  return finalizeEvent({ kind: 30311, content: '', created_at: 1, tags }, authorSecret);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestStreamTipInvoice', () => {
  it('attaches the verified stream event when the recipient is the author', async () => {
    const authorSecret = generateSecretKey();
    const author = getPublicKey(authorSecret);
    const event = streamEvent(authorSecret, [['d', 'show']]);

    const { result, callbackUrl } = await captureRequest(event, author);
    const nostr = callbackUrl.searchParams.get('nostr');

    expect(result.plain).toBe(false);
    expect(result.attachedNote).toBe(true);
    expect(nostr).not.toBeNull();
    const request = JSON.parse(nostr!) as { kind: number; tags: string[][] };
    expect(request.kind).toBe(9734);
    expect(request.tags).toContainEqual(['e', event.id]);
    expect(request.tags).toContainEqual(['k', '30311']);
    expect(request.tags).toContainEqual(['a', `30311:${author}:show`]);
  });

  it('attaches the verified stream event when the recipient is an explicit host', async () => {
    const host = getPublicKey(generateSecretKey());
    const event = streamEvent(generateSecretKey(), [['d', 'show'], ['p', host, '', 'host']]);

    const { result, callbackUrl } = await captureRequest(event, host.toUpperCase());

    expect(result.plain).toBe(false);
    expect(callbackUrl.searchParams.get('nostr')).not.toBeNull();
  });

  it('omits the stream event for a role-less p tag recipient', async () => {
    const other = getPublicKey(generateSecretKey());
    const event = streamEvent(generateSecretKey(), [['d', 'show'], ['p', other]]);

    const { result, callbackUrl } = await captureRequest(event, other);

    expect(result.plain).toBe(true);
    expect(result.attachedNote).toBe(false);
    expect(callbackUrl.searchParams.get('nostr')).toBeNull();
  });

  it('omits the stream event when the event id no longer verifies', async () => {
    const host = getPublicKey(generateSecretKey());
    const event = streamEvent(generateSecretKey(), [['d', 'show'], ['p', host, '', 'host']]);
    const tampered = { ...JSON.parse(JSON.stringify(event)), id: '0'.repeat(64) } as NostrToolsEvent;

    const { result, callbackUrl } = await captureRequest(tampered, host);

    expect(result.plain).toBe(true);
    expect(callbackUrl.searchParams.get('nostr')).toBeNull();
  });
});
