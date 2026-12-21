import type { NPool } from '@nostrify/nostrify';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TARGET = 'a'.repeat(64);
const VIEWER = 'b'.repeat(64);
const READ = 'wss://read.example';
const READ_TWO = 'wss://read-two.example';

const { queryLibraryEventsMock, outboxEventsForProfileMock } = vi.hoisted(() => ({
  queryLibraryEventsMock: vi.fn(),
  outboxEventsForProfileMock: vi.fn(),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: {} as NPool }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: VIEWER } }),
}));

vi.mock('@/hooks/useViewerReadRelays', () => ({
  useViewerReadRelays: () => [READ, READ_TWO],
}));

vi.mock('@/hooks/useFollowedPeople', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useFollowedPeople')>('@/hooks/useFollowedPeople');
  return {
    ...actual,
    useFollowedPeople: () => ({
      hiddenSections: [],
      hasReadRelays: true,
      isError: false,
      isLoading: false,
      isFetching: false,
      isPartial: false,
      data: undefined,
      error: null,
      refetch: vi.fn(),
      setSectionVisibility: { isPending: false, error: null, mutate: vi.fn() },
    }),
  };
});

vi.mock('@/lib/libraryQuery', async () => {
  const actual = await vi.importActual<typeof import('@/lib/libraryQuery')>('@/lib/libraryQuery');
  return { ...actual, queryLibraryEvents: queryLibraryEventsMock };
});

vi.mock('@/lib/outboxRelays', async () => {
  const actual = await vi.importActual<typeof import('@/lib/outboxRelays')>('@/lib/outboxRelays');
  return { ...actual, outboxEventsForProfile: outboxEventsForProfileMock };
});

import { useProfilePrivacy } from '@/hooks/useProfilePrivacy';

function wrapper() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryFn: async () => { throw new Error('Unexpected query'); } },
      mutations: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('useProfilePrivacy fail-closed visitor checks', () => {
  beforeEach(() => {
    queryLibraryEventsMock.mockReset();
    outboxEventsForProfileMock.mockReset();
    outboxEventsForProfileMock.mockResolvedValue({
      events: [],
      complete: true,
      completedRelays: [],
      incompleteRelays: [],
      failedRelays: [],
      relayListIncomplete: false,
    });
  });

  it('treats a partial read with no hidden tags as unknown, not public', async () => {
    queryLibraryEventsMock.mockResolvedValue({
      events: [],
      eventsByRelay: {},
      complete: false,
      completedRelays: [READ],
      incompleteRelays: [READ_TWO],
      failedRelays: [READ_TWO],
    });

    const { result } = renderHook(() => useProfilePrivacy(TARGET), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.privacyUnknown).toBe(true);
    expect(result.current.isHidden('liked')).toBe(true);
  });

  it('treats a failed outbox relay-list lookup as unknown, not public', async () => {
    queryLibraryEventsMock.mockResolvedValue({
      events: [],
      eventsByRelay: {},
      complete: true,
      completedRelays: [READ, READ_TWO],
      incompleteRelays: [],
      failedRelays: [],
    });
    outboxEventsForProfileMock.mockResolvedValue({
      events: [],
      complete: false,
      completedRelays: [],
      incompleteRelays: [],
      failedRelays: [],
      relayListIncomplete: true,
    });

    const { result } = renderHook(() => useProfilePrivacy(TARGET), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.privacyUnknown).toBe(true);
    expect(result.current.isHidden('liked')).toBe(true);
  });

  it('allows public sections only after a complete read', async () => {
    queryLibraryEventsMock.mockResolvedValue({
      events: [],
      eventsByRelay: {},
      complete: true,
      completedRelays: [READ, READ_TWO],
      incompleteRelays: [],
      failedRelays: [],
    });

    const { result } = renderHook(() => useProfilePrivacy(TARGET), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.privacyUnknown).toBe(false);
    expect(result.current.isHidden('liked')).toBe(false);
  });

  it('reports an error when no read relay finished', async () => {
    queryLibraryEventsMock.mockResolvedValue({
      events: [],
      eventsByRelay: {},
      complete: false,
      completedRelays: [],
      incompleteRelays: [READ, READ_TWO],
      failedRelays: [READ, READ_TWO],
    });

    const { result } = renderHook(() => useProfilePrivacy(TARGET), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3000 });

    expect(result.current.privacyUnknown).toBe(true);
    expect(result.current.isHidden('liked')).toBe(true);
  });
});
