import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { editableProfileValues } from '@/lib/profileMetadata';

const PUBKEY = 'a'.repeat(64);
const RELAY = 'wss://read.example';

const { fetchProfileEventsMock, publishMock } = vi.hoisted(() => ({
  fetchProfileEventsMock: vi.fn(),
  publishMock: vi.fn(),
}));

vi.mock('@nostrify/react', () => ({
  useNostr: () => ({ nostr: {} as NPool }),
}));

vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: PUBKEY } }),
}));

vi.mock('@/hooks/useViewerReadRelays', () => ({
  useViewerReadRelays: () => [RELAY],
}));

vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      appRelayMetadata: { relays: [], updatedAt: 0 },
      userRelayMetadata: { relays: [], updatedAt: 0 },
      userRelayPubkey: '',
      excludedUserRelays: { pubkey: '', read: [], write: [] },
    },
  }),
}));

vi.mock('@/hooks/useNostrPublish', () => ({
  useLibraryPublish: () => ({ mutateAsync: publishMock }),
}));

vi.mock('@/lib/profileBatch', async () => {
  const actual = await vi.importActual<typeof import('@/lib/profileBatch')>('@/lib/profileBatch');
  return { ...actual, fetchProfileEvents: fetchProfileEventsMock };
});

import { useProfileEditor } from '@/hooks/useProfileEditor';

function kind0(id: string, content: string): NostrEvent {
  return {
    id,
    pubkey: PUBKEY,
    kind: 0,
    created_at: 100,
    content,
    tags: [],
    sig: '0'.repeat(128),
  };
}

function lookup(events: NostrEvent[], complete = true) {
  return {
    events,
    answered: complete,
    failed: !complete,
    complete,
    completedRelays: complete ? [RELAY] : [],
    incompleteRelays: complete ? [] : [RELAY],
    failedRelays: complete ? [] : [RELAY],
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

async function renderEditor(initial: NostrEvent | undefined, fresh: ReturnType<typeof lookup>) {
  const queue = [lookup(initial ? [initial] : []), fresh];
  fetchProfileEventsMock.mockImplementation(async () => queue.shift() ?? fresh);
  publishMock.mockImplementation(async (template: { kind: number; content: string }) => kind0('c'.repeat(64), template.content));
  const view = renderHook(() => useProfileEditor(), { wrapper: wrapper() });
  await waitFor(() => expect(view.result.current.latest.data).toBeDefined());
  return view;
}

describe('useProfileEditor save merging', () => {
  beforeEach(() => {
    fetchProfileEventsMock.mockReset();
    publishMock.mockReset();
  });

  it('keeps loaded fields when a complete pre-save lookup finds no profile', async () => {
    const loadedEvent = kind0('1'.repeat(64), JSON.stringify({
      name: 'alice',
      display_name: 'Alice',
      about: 'Original bio',
      custom_field: { nested: true },
    }));
    const { result } = await renderEditor(loadedEvent, lookup([]));
    const loaded = result.current.latest.data!;
    const initial = editableProfileValues(loaded.record);

    await act(async () => {
      await result.current.save({ loaded, initial, current: { ...initial, display_name: 'Alicia' } });
    });

    expect(publishMock).toHaveBeenCalledTimes(1);
    const content = JSON.parse(publishMock.mock.calls[0][0].content) as Record<string, unknown>;
    expect(content).toEqual({
      name: 'alice',
      display_name: 'Alicia',
      about: 'Original bio',
      custom_field: { nested: true },
    });
  });

  it('merges edits onto a populated fresh profile without wiping its fields', async () => {
    const loadedEvent = kind0('1'.repeat(64), JSON.stringify({
      name: 'alice',
      display_name: 'Alice',
      about: 'Old bio',
    }));
    const freshEvent = kind0('2'.repeat(64), JSON.stringify({
      name: 'alice',
      display_name: 'Alice',
      about: 'Updated elsewhere',
      other_client: { address: 'scruple:alice' },
    }));
    const { result } = await renderEditor(loadedEvent, lookup([freshEvent]));
    const loaded = result.current.latest.data!;
    const initial = editableProfileValues(loaded.record);

    await act(async () => {
      await result.current.save({ loaded, initial, current: { ...initial, display_name: 'Alicia' } });
    });

    expect(publishMock).toHaveBeenCalledTimes(1);
    const content = JSON.parse(publishMock.mock.calls[0][0].content) as Record<string, unknown>;
    expect(content).toEqual({
      name: 'alice',
      display_name: 'Alicia',
      about: 'Updated elsewhere',
      other_client: { address: 'scruple:alice' },
    });
  });

  it('does not publish when the pre-save lookup is incomplete', async () => {
    const loadedEvent = kind0('1'.repeat(64), JSON.stringify({ name: 'alice', about: 'Old bio' }));
    const { result } = await renderEditor(loadedEvent, lookup([], false));
    const loaded = result.current.latest.data!;
    const initial = editableProfileValues(loaded.record);

    await expect(act(async () => {
      await result.current.save({ loaded, initial, current: { ...initial, about: 'New bio' } });
    })).rejects.toThrow(/Could not verify your current profile/);
    expect(publishMock).not.toHaveBeenCalled();
  });
});
