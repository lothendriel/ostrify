import type { NPool } from '@nostrify/nostrify';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorData } from '@/lib/authorQueries';

const mocks = vi.hoisted(() => ({
  fetchAuthorData: vi.fn(),
  fetchPaymentMethod: vi.fn(),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: {} as NPool }),
}));

vi.mock('@/hooks/useAuthor', () => ({
  useAuthorReadRelays: () => [],
}));

vi.mock('@/lib/authorQueries', async () => {
  const actual = await vi.importActual<typeof import('@/lib/authorQueries')>('@/lib/authorQueries');
  return { ...actual, fetchAuthorData: mocks.fetchAuthorData };
});

vi.mock('@/hooks/usePaymentMethod', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/usePaymentMethod')>('@/hooks/usePaymentMethod');
  return { ...actual, fetchPaymentMethod: mocks.fetchPaymentMethod };
});

import { useStreamRecipient } from '@/hooks/useStreamRecipient';

const PAY_REQUEST = {
  tag: 'payRequest',
  callback: 'https://pay.example/cb',
  minSendable: 1000,
  maxSendable: 100_000_000,
  metadata: '[["text/plain","Host"]]',
  commentAllowed: 0,
  allowsNostr: true,
  nostrPubkey: 'f'.repeat(64),
};

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function streamWithTags(authorSecret: Uint8Array, tags: string[][]) {
  return finalizeEvent({ kind: 30311, content: '', created_at: 1, tags }, authorSecret);
}

beforeEach(() => {
  mocks.fetchAuthorData.mockReset();
  mocks.fetchPaymentMethod.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('useStreamRecipient', () => {
  it('skips an author without a Lightning address and pays the tagged host', async () => {
    const authorSecret = generateSecretKey();
    const author = getPublicKey(authorSecret);
    const host = getPublicKey(generateSecretKey());
    const event = streamWithTags(authorSecret, [['d', 'show'], ['p', host.toUpperCase(), '', 'host']]);
    mocks.fetchAuthorData.mockImplementation(async (_nostr: unknown, pubkey: string): Promise<AuthorData> => (
      pubkey === author ? { metadata: { name: 'Author' } } : { metadata: { name: 'Host', lud16: 'host@pay.example' } }
    ));
    mocks.fetchPaymentMethod.mockResolvedValue({
      source: { lud16: 'host@pay.example' },
      params: { ...PAY_REQUEST },
    });

    const { result } = renderHook(() => useStreamRecipient(event), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.recipient?.pubkey).toBe(host));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.recipient).toMatchObject({
      pubkey: host,
      name: 'Host',
      source: { lud16: 'host@pay.example' },
    });
  });

  it('reports loading while a higher-priority candidate is unresolved', async () => {
    const authorSecret = generateSecretKey();
    const author = getPublicKey(authorSecret);
    const host = getPublicKey(generateSecretKey());
    const event = streamWithTags(authorSecret, [['d', 'show'], ['p', host, '', 'host']]);
    let resolveAuthor: ((data: AuthorData) => void) | undefined;
    const authorPromise = new Promise<AuthorData>((resolve) => {
      resolveAuthor = resolve;
    });
    mocks.fetchAuthorData.mockImplementation(async (_nostr: unknown, pubkey: string): Promise<AuthorData> => (
      pubkey === author ? authorPromise : { metadata: { name: 'Host', lud16: 'host@pay.example' } }
    ));
    mocks.fetchPaymentMethod.mockResolvedValue({
      source: { lud16: 'host@pay.example' },
      params: { ...PAY_REQUEST },
    });

    const { result } = renderHook(() => useStreamRecipient(event), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isLoading).toBe(true));
    expect(result.current.recipient).toBeUndefined();

    resolveAuthor?.({ metadata: { name: 'Author' } });
    await waitFor(() => expect(result.current.recipient?.pubkey).toBe(host));
    expect(result.current.isLoading).toBe(false);
  });

  it('prefers the author when both author and host can receive payments', async () => {
    const authorSecret = generateSecretKey();
    const author = getPublicKey(authorSecret);
    const host = getPublicKey(generateSecretKey());
    const event = streamWithTags(authorSecret, [['d', 'show'], ['p', host, '', 'host']]);
    mocks.fetchAuthorData.mockImplementation(async (_nostr: unknown, pubkey: string): Promise<AuthorData> => (
      pubkey === author
        ? { metadata: { name: 'Author', lud16: 'author@pay.example' } }
        : { metadata: { name: 'Host', lud16: 'host@pay.example' } }
    ));
    mocks.fetchPaymentMethod.mockImplementation(async (metadata: { lud16?: string } | undefined) => ({
      source: { lud16: metadata?.lud16 ?? '' },
      params: { ...PAY_REQUEST },
    }));

    const { result } = renderHook(() => useStreamRecipient(event), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.recipient?.pubkey).toBe(author));
    expect(result.current.recipient?.name).toBe('Author');
  });

  it('returns no recipient for a tampered stream event', () => {
    const host = getPublicKey(generateSecretKey());
    const event = streamWithTags(generateSecretKey(), [['d', 'show'], ['p', host, '', 'host']]);
    const tampered = { ...JSON.parse(JSON.stringify(event)), id: '0'.repeat(64) } as typeof event;

    const { result } = renderHook(() => useStreamRecipient(tampered), { wrapper: wrapper() });

    expect(result.current).toEqual({ recipient: undefined, isLoading: false });
    expect(mocks.fetchAuthorData).not.toHaveBeenCalled();
  });
});
