import type { NostrEvent } from '@nostrify/nostrify';
import type { Track } from '@/lib/music';
import type { SavedAudiobook } from '@/hooks/useAudiobookLibrary';

/** Audiobook chapters reuse the music track kind, marked with the tags below. */
export const AUDIOBOOK_KIND = 36787;
/** Relay-indexed topic tag, used to query chapters: `{ kinds: [36787], '#t': ['audiobook'] }`. */
export const AUDIOBOOK_TOPIC = 'audiobook';
/** Ostrify marker checked after the relay query, so music that only carries `t=audiobook` is not treated as a book. */
export const AUDIOBOOK_TYPE_TAG = 'ostrify_type';
export const AUDIOBOOK_TYPE_VALUE = 'audiobook';
/** Records that the publisher confirmed they hold the rights. Required on every chapter Ostrify publishes. */
export const AUDIOBOOK_RIGHTS_TAG = 'ostrify_rights';
export const AUDIOBOOK_RIGHTS_ATTESTED = 'attested';

/** Label carried by audiobook reports inside their encrypted NIP-17 rumor. */
export const AUDIOBOOK_REPORT_NAMESPACE = 'ostrify';
export const AUDIOBOOK_REPORT_LABEL = 'audiobook-report';
/** Tag inside a report rumor naming it as an Ostrify audiobook report. */
export const AUDIOBOOK_REPORT_TAG = 'ostrify-audiobook-report-v1';

const MIB = 1024 * 1024;
/** Chapters above this size get a warning: some Blossom servers may refuse them. */
export const AUDIOBOOK_CHAPTER_WARN_BYTES = 100 * MIB;
/** Chapters above this size are not accepted. */
export const AUDIOBOOK_CHAPTER_MAX_BYTES = 200 * MIB;
export const AUDIOBOOK_MAX_CHAPTERS = 200;

export const AUDIOBOOK_LICENSES = [
  'Public domain',
  'CC0',
  'CC BY',
  'CC BY-SA',
  'CC BY-NC',
  'All rights reserved (I own or licensed the rights)',
] as const;

const HEX64 = /^[0-9a-f]{64}$/;
const BOOK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;

export interface NostrAudiobook extends SavedAudiobook {
  source: 'nostr';
  catalogId: string;
  pubkey: string;
  bookId: string;
  chapters: Track[];
  narrator?: string;
  license?: string;
  description?: string;
  /** Hidden when every chapter is hidden in Ostrify. */
  visibility: 'public' | 'hidden';
  createdAt: number;
}

export interface AudiobookChapterInput {
  /** Stable `d` value of the chapter event. */
  chapterId: string;
  url: string;
  chapterTitle: string;
  trackNumber: number;
  book: {
    id: string;
    title: string;
    author: string;
    narrator?: string;
    language?: string;
    license?: string;
    genres?: string[];
    cover?: string;
  };
  rightsAttested: boolean;
  mime?: string;
  duration?: number;
  /** NIP-94 tags returned by the Blossom upload. */
  mediaTags?: string[][];
}

function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tagName]) => tagName === name)?.[1]?.trim() || undefined;
}

export function isAudiobookEvent(event: NostrEvent): boolean {
  return event.kind === AUDIOBOOK_KIND && event.tags.some(([name, value]) => name === AUDIOBOOK_TYPE_TAG && value === AUDIOBOOK_TYPE_VALUE);
}

export function isValidAudiobookBookId(bookId: string): boolean {
  return BOOK_ID.test(bookId);
}

/** URL- and library-safe ID of a Nostr audiobook: the publisher's pubkey and the book's `album_id`. */
export function nostrAudiobookCatalogId(pubkey: string, bookId: string): string {
  return `${pubkey.toLowerCase()}_${bookId}`;
}

export function parseNostrAudiobookCatalogId(catalogId: string): { pubkey: string; bookId: string } | undefined {
  const separator = catalogId.indexOf('_');
  if (separator !== 64) return undefined;
  const pubkey = catalogId.slice(0, separator).toLowerCase();
  const bookId = catalogId.slice(separator + 1);
  return HEX64.test(pubkey) && BOOK_ID.test(bookId) ? { pubkey, bookId } : undefined;
}

/** Returns a message when a chapter file can't be published, or a warning when it may be refused by some servers. */
export function checkChapterSize(bytes: number): { level: 'ok' | 'warn' | 'error'; message?: string } {
  const megabytes = Math.ceil(bytes / MIB);
  if (bytes > AUDIOBOOK_CHAPTER_MAX_BYTES) {
    return { level: 'error', message: `This file is ${megabytes} MB. Chapters can be at most ${AUDIOBOOK_CHAPTER_MAX_BYTES / MIB} MB; split it into shorter chapters or export it at a lower bitrate.` };
  }
  if (bytes > AUDIOBOOK_CHAPTER_WARN_BYTES) {
    return { level: 'warn', message: `${megabytes} MB. Some Blossom servers refuse files this large, so the upload may fail.` };
  }
  return { level: 'ok' };
}

/** Tags for one chapter event. Throws when the rights attestation is missing or a required field is empty. */
export function buildAudiobookChapterTags(input: AudiobookChapterInput): string[][] {
  if (!input.rightsAttested) throw new Error('Confirm that you have the rights to publish this audiobook.');
  const title = input.book.title.trim();
  const author = input.book.author.trim();
  const chapterTitle = input.chapterTitle.trim();
  if (!title || !author) throw new Error('The book needs a title and an author.');
  if (!chapterTitle) throw new Error('Every chapter needs a title.');
  if (!isValidAudiobookBookId(input.book.id)) throw new Error('The book ID is not valid.');
  if (!Number.isInteger(input.trackNumber) || input.trackNumber < 1) throw new Error('The chapter number is not valid.');

  const tags: string[][] = [
    ['d', input.chapterId],
    ['title', chapterTitle],
    ['url', input.url],
    // `artist` lets other kind 36787 clients show the author where they show a musician.
    ['artist', author],
    ['author', author],
    ['album', title],
    ['album_id', input.book.id],
    ['track_number', String(input.trackNumber)],
    ['alt', `Audiobook chapter: ${title} — ${chapterTitle}`],
    ['t', AUDIOBOOK_TOPIC],
    [AUDIOBOOK_TYPE_TAG, AUDIOBOOK_TYPE_VALUE],
    [AUDIOBOOK_RIGHTS_TAG, AUDIOBOOK_RIGHTS_ATTESTED],
  ];
  const narrator = input.book.narrator?.trim();
  if (narrator) tags.push(['narrator', narrator]);
  const language = input.book.language?.trim();
  if (language) tags.push(['language', language]);
  const license = input.book.license?.trim();
  if (license) tags.push(['license', license]);
  if (input.book.cover) tags.push(['image', input.book.cover]);
  if (input.duration && Number.isFinite(input.duration) && input.duration > 0) tags.push(['duration', String(Math.round(input.duration))]);
  for (const genre of new Set((input.book.genres ?? []).map(value => value.trim().toLowerCase()).filter(Boolean))) {
    if (genre !== AUDIOBOOK_TOPIC) tags.push(['t', genre]);
  }
  const taken = new Set(tags.map(([name]) => name));
  for (const tag of input.mediaTags ?? []) {
    if (tag[0] && !taken.has(tag[0])) tags.push([...tag]);
  }
  if (input.mime?.startsWith('audio/') && !tags.some(([name]) => name === 'm')) tags.push(['m', input.mime]);
  return tags;
}

/** Group chapter tracks into books by publisher and `album_id`, keeping the newest revision of each chapter. */
export function groupAudiobookChapters(chapters: Track[]): NostrAudiobook[] {
  const byBook = new Map<string, Map<string, Track>>();
  for (const chapter of chapters) {
    if (chapter.kind !== 'audiobook' || !chapter.event || !chapter.albumId || !chapter.addressableId) continue;
    if (!HEX64.test(chapter.pubkey) || !isValidAudiobookBookId(chapter.albumId)) continue;
    const key = nostrAudiobookCatalogId(chapter.pubkey, chapter.albumId);
    const revisions = byBook.get(key) ?? new Map<string, Track>();
    const current = revisions.get(chapter.addressableId);
    if (!current || chapter.createdAt > current.createdAt) revisions.set(chapter.addressableId, chapter);
    byBook.set(key, revisions);
  }

  const books: NostrAudiobook[] = [];
  for (const [catalogId, revisions] of byBook) {
    const ordered = [...revisions.values()].sort((left, right) => (left.trackNumber ?? Number.MAX_SAFE_INTEGER) - (right.trackNumber ?? Number.MAX_SAFE_INTEGER) || left.createdAt - right.createdAt);
    const newest = ordered.reduce((latest, chapter) => chapter.createdAt > latest.createdAt ? chapter : latest);
    const event = newest.event;
    if (!event || !newest.albumId) continue;
    const durations = ordered.map(chapter => chapter.duration);
    const covers = [...new Set(ordered.map(chapter => chapter.image).filter((image): image is string => !!image))];
    books.push({
      id: `nostr:${catalogId}`,
      source: 'nostr',
      catalogId,
      pubkey: newest.pubkey,
      bookId: newest.albumId,
      title: newest.album || 'Untitled audiobook',
      author: tagValue(event, 'author') || newest.artist || 'Unknown author',
      narrator: tagValue(event, 'narrator'),
      language: tagValue(event, 'language'),
      license: tagValue(event, 'license'),
      description: event.content.trim() || undefined,
      covers,
      duration: durations.every((duration): duration is number => typeof duration === 'number') ? durations.reduce((total, duration) => total + duration, 0) : undefined,
      sectionCount: ordered.length,
      chapters: ordered,
      visibility: ordered.every(chapter => chapter.visibility === 'hidden') ? 'hidden' : 'public',
      createdAt: newest.createdAt,
    });
  }
  return books.sort((left, right) => right.createdAt - left.createdAt);
}

/** True when the track is a chapter of the given saved or catalog book. */
export function isTrackFromAudiobook(track: Pick<Track, 'id' | 'kind' | 'pubkey' | 'albumId'> | undefined | null, book: Pick<SavedAudiobook, 'id' | 'source' | 'catalogId'>): boolean {
  if (!track || track.kind !== 'audiobook') return false;
  if (book.source === 'nostr' || book.id.startsWith('nostr:')) {
    const parsed = parseNostrAudiobookCatalogId(book.catalogId ?? book.id.replace(/^nostr:/, ''));
    return !!parsed && track.pubkey === parsed.pubkey && track.albumId === parsed.bookId;
  }
  return track.id.startsWith(`${book.id}:`);
}
