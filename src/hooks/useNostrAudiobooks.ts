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

const CHAPTER_QUERY_LIMIT = 500;

/** Parse chapter events, dropping anything hidden from this viewer or published by a blocked account. */
function visibleChapters(events: NostrEvent[], viewerPubkey: string | undefined): Track[] {
  return events
    .map(eventToAudiobookChapter)
    .filter((chapter): chapter is Track => !!chapter && isTrackVisibleInOstrify(chapter, viewerPubkey));
}

function useChapterQuery(queryKey: unknown[], filter: NostrFilter | undefined, viewerPubkey: string | undefined, enabled: boolean, includeTakenDown = false) {
  const { nostr } = useNostr();
  return useQuery({
    queryKey,
    enabled: enabled && !!filter,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<NostrAudiobook[]> => {
      if (!filter) return [];
      const events = await nostr.query([filter], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
      return groupAudiobookChapters(visibleChapters(events, viewerPubkey)).filter(book => includeTakenDown || !isAudiobookTakenDown(book.catalogId));
    },
  });
}

/** Audiobooks published on Nostr that are visible to everyone in Ostrify, newest first. */
export function useNostrAudiobookCatalog(enabled = true) {
  return useChapterQuery(
    ['nostr-audiobooks', 'catalog'],
    { kinds: [AUDIOBOOK_KIND], '#t': [AUDIOBOOK_TOPIC], limit: CHAPTER_QUERY_LIMIT },
    undefined,
    enabled,
  );
}

/** One Nostr audiobook with all of its chapters. The publisher also sees their own hidden books. */
export function useNostrAudiobook(catalogId: string | undefined) {
  const { user } = useCurrentUser();
  const parsed = catalogId ? parseNostrAudiobookCatalogId(catalogId) : undefined;
  const query = useChapterQuery(
    ['nostr-audiobooks', 'book', parsed?.pubkey ?? '', user?.pubkey ?? ''],
    parsed ? { kinds: [AUDIOBOOK_KIND], authors: [parsed.pubkey], '#t': [AUDIOBOOK_TOPIC], limit: CHAPTER_QUERY_LIMIT } : undefined,
    user?.pubkey,
    !!parsed,
  );
  return { ...query, data: parsed ? query.data?.find(book => book.bookId === parsed.bookId) : undefined };
}

/** Every audiobook the signed-in account has published, including hidden and taken-down ones. */
export function useMyAudiobooks() {
  const { user } = useCurrentUser();
  return useChapterQuery(
    ['nostr-audiobooks', 'mine', user?.pubkey ?? ''],
    user ? { kinds: [AUDIOBOOK_KIND], authors: [user.pubkey], '#t': [AUDIOBOOK_TOPIC], limit: CHAPTER_QUERY_LIMIT } : undefined,
    user?.pubkey,
    !!user,
    // Publishers still see a book the moderators removed, so they can tell what happened and delete it.
    true,
  );
}
