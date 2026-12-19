import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { eventToAudiobookChapter, eventToTrack, type Track } from '@/lib/music';
import {
  AUDIOBOOK_CHAPTER_MAX_BYTES,
  AUDIOBOOK_CHAPTER_WARN_BYTES,
  AUDIOBOOK_KIND,
  buildAudiobookChapterTags,
  checkChapterSize,
  groupAudiobookChapters,
  isAudiobookEvent,
  isTrackFromAudiobook,
  nostrAudiobookCatalogId,
  parseNostrAudiobookCatalogId,
  type AudiobookChapterInput,
} from '@/lib/audiobooks';

const PUBKEY = 'a'.repeat(64);

function input(overrides: Partial<AudiobookChapterInput> = {}): AudiobookChapterInput {
  return {
    chapterId: 'chapter-1',
    url: 'https://example.org/chapter-1.mp3',
    chapterTitle: 'Chapter 1',
    trackNumber: 1,
    book: { id: 'book-1', title: 'A Book', author: 'An Author', narrator: 'A Reader', genres: ['Fiction', 'fiction', 'audiobook'] },
    rightsAttested: true,
    mime: 'audio/mpeg',
    duration: 61.4,
    ...overrides,
  };
}

function chapterEvent(overrides: Partial<AudiobookChapterInput> = {}, createdAt = 100): NostrEvent {
  const chapter = input(overrides);
  return { id: `${chapter.chapterId}-${createdAt}`.padEnd(64, '0'), pubkey: PUBKEY, kind: AUDIOBOOK_KIND, created_at: createdAt, content: 'About the book', tags: buildAudiobookChapterTags(chapter), sig: '' };
}

function chapters(events: NostrEvent[]): Track[] {
  return events.map(eventToAudiobookChapter).filter((track): track is Track => !!track);
}

describe('buildAudiobookChapterTags', () => {
  it('marks the chapter as an attested audiobook and groups it by book', () => {
    const tags = buildAudiobookChapterTags(input());
    expect(tags).toContainEqual(['t', 'audiobook']);
    expect(tags).toContainEqual(['ostrify_type', 'audiobook']);
    expect(tags).toContainEqual(['ostrify_rights', 'attested']);
    expect(tags).toContainEqual(['album_id', 'book-1']);
    expect(tags).toContainEqual(['track_number', '1']);
    expect(tags).toContainEqual(['duration', '61']);
    expect(tags.filter(([name]) => name === 't')).toEqual([['t', 'audiobook'], ['t', 'fiction']]);
  });

  it('refuses to build a chapter without the rights attestation', () => {
    expect(() => buildAudiobookChapterTags(input({ rightsAttested: false }))).toThrow(/rights/);
  });

  it('requires a book title, an author and a chapter title', () => {
    expect(() => buildAudiobookChapterTags(input({ chapterTitle: ' ' }))).toThrow();
    expect(() => buildAudiobookChapterTags(input({ book: { id: 'book-1', title: '', author: 'An Author' } }))).toThrow();
  });

  it('does not let upload tags replace the tags it sets', () => {
    const tags = buildAudiobookChapterTags(input({ mediaTags: [['url', 'https://example.org/other.mp3'], ['x', 'abc']] }));
    expect(tags.filter(([name]) => name === 'url')).toEqual([['url', 'https://example.org/chapter-1.mp3']]);
    expect(tags).toContainEqual(['x', 'abc']);
  });
});

describe('audiobook parsing', () => {
  it('parses a chapter as an audiobook and keeps it out of music', () => {
    const event = chapterEvent();
    expect(isAudiobookEvent(event)).toBe(true);
    expect(eventToTrack(event)).toBeNull();
    expect(eventToAudiobookChapter(event)).toMatchObject({ kind: 'audiobook', title: 'Chapter 1', albumId: 'book-1', trackNumber: 1 });
  });

  it('treats music that only carries the audiobook topic as music', () => {
    const event = chapterEvent();
    const music = { ...event, tags: event.tags.filter(([name]) => name !== 'ostrify_type') };
    expect(isAudiobookEvent(music)).toBe(false);
    expect(eventToAudiobookChapter(music)).toBeNull();
    expect(eventToTrack(music)).toMatchObject({ kind: 'music' });
  });
});

describe('groupAudiobookChapters', () => {
  it('groups chapters into one book in chapter order and keeps the newest revision', () => {
    const books = groupAudiobookChapters(chapters([
      chapterEvent({ chapterId: 'chapter-2', chapterTitle: 'Chapter 2', trackNumber: 2, url: 'https://example.org/chapter-2.mp3' }),
      chapterEvent({ chapterTitle: 'Old title' }, 100),
      chapterEvent({ chapterTitle: 'New title' }, 200),
      chapterEvent({ chapterId: 'other', book: { id: 'book-2', title: 'Another Book', author: 'An Author' }, url: 'https://example.org/other.mp3' }, 50),
    ]));
    expect(books.map(book => book.title)).toEqual(['A Book', 'Another Book']);
    expect(books[0]).toMatchObject({ source: 'nostr', catalogId: `${PUBKEY}_book-1`, author: 'An Author', narrator: 'A Reader', sectionCount: 2, duration: 122, description: 'About the book' });
    expect(books[0].chapters.map(chapter => chapter.title)).toEqual(['New title', 'Chapter 2']);
    expect(isTrackFromAudiobook(books[0].chapters[0], books[0])).toBe(true);
    expect(isTrackFromAudiobook(books[0].chapters[0], books[1])).toBe(false);
  });
});

describe('catalog IDs', () => {
  it('round-trips a publisher and book ID and rejects malformed IDs', () => {
    expect(parseNostrAudiobookCatalogId(nostrAudiobookCatalogId(PUBKEY, 'book-1'))).toEqual({ pubkey: PUBKEY, bookId: 'book-1' });
    expect(parseNostrAudiobookCatalogId('not-a-pubkey_book-1')).toBeUndefined();
    expect(parseNostrAudiobookCatalogId(`${PUBKEY}_bad/id`)).toBeUndefined();
  });
});

describe('checkChapterSize', () => {
  it('accepts normal files, warns about large ones and rejects files over the limit', () => {
    expect(checkChapterSize(10 * 1024 * 1024).level).toBe('ok');
    expect(checkChapterSize(AUDIOBOOK_CHAPTER_WARN_BYTES + 1).level).toBe('warn');
    expect(checkChapterSize(AUDIOBOOK_CHAPTER_MAX_BYTES + 1).level).toBe('error');
  });
});
