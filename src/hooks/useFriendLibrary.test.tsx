import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TARGET = 'a'.repeat(64);
const VIEWER = 'b'.repeat(64);

const { queryLibraryEventsMock, outboxEventsForProfileMock } = vi.hoisted(() => ({
  queryLibraryEventsMock: vi.fn(),
  outboxEventsForProfileMock: vi.fn(),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: { query: vi.fn(), relay: vi.fn() } as unknown as NPool }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: VIEWER } }),
}));

vi.mock('@/hooks/useViewerReadRelays', () => ({
  useViewerReadRelays: () => ['wss://read.example'],
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayMetadata: { relays: [{ url: 'wss://read.example', read: true, write: true }], updatedAt: 0 },
      appRelayMetadata: { relays: [{ url: 'wss://read.example', read: true, write: true }], updatedAt: 0 },
      userRelayMetadata: { relays: [], updatedAt: 0 },
      userRelayPubkey: '',
      excludedUserRelays: { pubkey: '', read: [], write: [] },
    },
  }),
}));

vi.mock('@/lib/libraryQuery', async () => {
  const actual = await vi.importActual<typeof import('@/lib/libraryQuery')>('@/lib/libraryQuery');
  return { ...actual, queryLibraryEvents: queryLibraryEventsMock };
});

vi.mock('@/lib/outboxRelays', async () => {
  const actual = await vi.importActual<typeof import('@/lib/outboxRelays')>('@/lib/outboxRelays');
  return { ...actual, outboxEventsForProfile: outboxEventsForProfileMock };
});

import { useFriendLibrary } from '@/hooks/useFriendLibrary';

function playlistEvent(id: string, tags: string[][], createdAt = 100): NostrEvent {
  return {
    id: id.repeat(64).slice(0, 64),
    pubkey: TARGET,
    kind: 30003,
    created_at: createdAt,
    content: '',
    tags,
    sig: '0'.repeat(128),
  };
}

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('useFriendLibrary private playlists', () => {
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

  it('excludes playlists marked private from public profile results', async () => {
    const publicEvent = playlistEvent('1', [
      ['d', 'playlist-aaaaaaaa'],
      ['title', 'Public playlist'],
      ['e', '3'.repeat(64)],
    ]);
    const privateEvent = playlistEvent('2', [
      ['d', 'playlist-bbbbbbbb'],
      ['title', 'Private playlist'],
      ['e', '4'.repeat(64)],
      ['ostrify-visibility', 'private'],
    ]);
    queryLibraryEventsMock.mockResolvedValue({
      events: [publicEvent, privateEvent],
      eventsByRelay: {},
      complete: true,
      completedRelays: ['wss://read.example'],
      incompleteRelays: [],
      failedRelays: [],
    });

    const { result } = renderHook(() => useFriendLibrary(TARGET), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(result.current.data?.playlists.map(playlist => playlist.id)).toEqual(['playlist-aaaaaaaa']);
    expect(result.current.data?.playlists.map(playlist => playlist.title)).toEqual(['Public playlist']);
  });

  it('reports an incomplete result when the outbox relay-list lookup fails', async () => {
    queryLibraryEventsMock.mockResolvedValue({
      events: [],
      eventsByRelay: {},
      complete: true,
      completedRelays: ['wss://read.example'],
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

    const { result } = renderHook(() => useFriendLibrary(TARGET), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(result.current.data?.incomplete).toBe(true);
    expect(result.current.isPartial).toBe(true);
  });
});
