import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { eventToAudiobookChapter, type Track } from '@/lib/music';
import { isTrackVisibleInOstrify } from '@/lib/musicVisibility';
import { isAudiobookTakenDown } from '@/lib/audiobookTakedowns';
import {
  AUDIOBOOK_KIND,
  AUDIOBOOK_TOPIC,
  groupAudiobookChapters,
  parseNostrAudiobookCatalogId,
  type NostrAudiobook,
} from '@/lib/audiobooks';

const PAGE_SIZE = 500;
/** Hard ceiling on pages so a runaway query can't loop forever. */
const MAX_PAGES = 20;

/** Parse chapter events, dropping anything hidden from this viewer or published by a blocked account. */
function visibleChapters(events: NostrEvent[], viewerPubkey: string | undefined): Track[] {
  return events
    .map(eventToAudiobookChapter)
    .filter((chapter): chapter is Track => !!chapter && isTrackVisibleInOstrify(chapter, viewerPubkey));
}

/**
 * Fetch every chapter matching the filter, paging with `until` until a short page.
 * Returns the events plus a flag for whether the result may be incomplete.
 */
async function fetchAllChapters(
  nostr: ReturnType<typeof useNostr>['nostr'],
  filter: NostrFilter,
  signal: AbortSignal,
): Promise<{ events: NostrEvent[]; truncated: boolean }> {
  const events: NostrEvent[] = [];
  let until: number | undefined;
  let truncated = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const pageFilter: NostrFilter = { ...filter, limit: PAGE_SIZE, ...(until === undefined ? {} : { until }) };
    const batch = await nostr.query([pageFilter], { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    events.push(...batch);
    if (batch.length < PAGE_SIZE) return { events, truncated };
    const oldest = Math.min(...batch.map(e => e.created_at));
    if (!Number.isFinite(oldest) || oldest <= 0 || (until !== undefined && oldest >= until)) {
      truncated = true;
      break;
    }
    until = oldest - 1;
  }
  // If we hit MAX_PAGES the result is probably incomplete; flag it.
  if (until !== undefined) truncated = true;
  return { events, truncated };
}

interface ChapterQueryResult {
  books: NostrAudiobook[];
  truncated: boolean;
}

function useChapterQuery(queryKey: unknown[], filter: NostrFilter | undefined, viewerPubkey: string | undefined, enabled: boolean, includeTakenDown = false) {
  const { nostr } = useNostr();
  return useQuery({
    queryKey,
    enabled: enabled && !!filter,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<ChapterQueryResult> => {
      if (!filter) return { books: [], truncated: false };
      const { events, truncated } = await fetchAllChapters(nostr, filter, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
      const books = groupAudiobookChapters(visibleChapters(events, viewerPubkey))
        .filter(book => includeTakenDown || !isAudiobookTakenDown(book.catalogId));
      return { books, truncated };
    },
  });
}

/** Audiobooks published on Nostr that are visible to everyone in Ostrify, newest first. */
export function useNostrAudiobookCatalog(enabled = true) {
  const query = useChapterQuery(
    ['nostr-audiobooks', 'catalog'],
    { kinds: [AUDIOBOOK_KIND], '#t': [AUDIOBOOK_TOPIC], limit: PAGE_SIZE },
    undefined,
    enabled,
  );
  return { ...query, data: query.data?.books, truncated: query.data?.truncated ?? false };
}

/** One Nostr audiobook with all of its chapters. The publisher also sees their own hidden books. */
export function useNostrAudiobook(catalogId: string | undefined) {
  const { user } = useCurrentUser();
  const parsed = catalogId ? parseNostrAudiobookCatalogId(catalogId) : undefined;
  const query = useChapterQuery(
    ['nostr-audiobooks', 'book', parsed?.pubkey ?? '', user?.pubkey ?? ''],
    parsed ? { kinds: [AUDIOBOOK_KIND], authors: [parsed.pubkey], '#t': [AUDIOBOOK_TOPIC], limit: PAGE_SIZE } : undefined,
    user?.pubkey,
    !!parsed,
  );
  return { ...query, data: parsed ? query.data?.books?.find(book => book.bookId === parsed.bookId) : undefined, truncated: query.data?.truncated ?? false };
}

/** Every audiobook the signed-in account has published, including hidden and taken-down ones. */
export function useMyAudiobooks() {
  const { user } = useCurrentUser();
  const query = useChapterQuery(
    ['nostr-audiobooks', 'mine', user?.pubkey ?? ''],
    user ? { kinds: [AUDIOBOOK_KIND], authors: [user.pubkey], '#t': [AUDIOBOOK_TOPIC], limit: PAGE_SIZE } : undefined,
    user?.pubkey,
    !!user,
    // Publishers still see a book the moderators removed, so they can tell what happened and delete it.
    true,
  );
  return { ...query, data: query.data?.books, truncated: query.data?.truncated ?? false };
}
