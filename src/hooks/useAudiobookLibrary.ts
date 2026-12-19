import { useEffect, useSyncExternalStore } from 'react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { sanitizeUrl } from '@/lib/sanitize';
import { parseNostrAudiobookCatalogId } from '@/lib/audiobooks';

const STORAGE_KEY = 'ostrify-audiobook-library-v1';
const STORAGE_OWNER_KEY = 'ostrify-audiobook-library-owner-v1';
const accountStorageKey = (pubkey: string) => `${STORAGE_KEY}:${pubkey}`;

export type AudiobookSource = 'librivox' | 'gutenberg' | 'nostr';

export interface SavedAudiobook {
  /** Source-qualified key, e.g. `librivox:123`, `gutenberg:archive-id` or `nostr:<pubkey>_<book id>`. */
  id: string;
  source?: AudiobookSource;
  catalogId?: string;
  title: string;
  author: string;
  covers: string[];
  language?: string;
  duration?: number;
  sectionCount: number;
}

export interface AudiobookCollection {
  id: string;
  title: string;
  audiobookIds: string[];
}

export interface AudiobookLibraryState {
  books: Record<string, SavedAudiobook>;
  favoriteIds: string[];
  collections: AudiobookCollection[];
}

const EMPTY_LIBRARY: AudiobookLibraryState = { books: {}, favoriteIds: [], collections: [] };
const EMPTY_SAVED_BOOKS: SavedAudiobook[] = [];
const listeners = new Set<() => void>();

export function parseAudiobookLibrary(value: string | null): AudiobookLibraryState {
  if (!value) return EMPTY_LIBRARY;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return EMPTY_LIBRARY;
    const source = parsed as Partial<AudiobookLibraryState>;
    const books: Record<string, SavedAudiobook> = {};
    const legacyBookKeys = new Map<string, string>();
    if (source.books && typeof source.books === 'object') {
      for (const [id, value] of Object.entries(source.books)) {
        if (!value || typeof value !== 'object') continue;
        const book = value as SavedAudiobook;
        const bookSource: AudiobookSource = book.source === 'nostr' || id.startsWith('nostr:') ? 'nostr' : book.source === 'gutenberg' || id.startsWith('gutenberg:') ? 'gutenberg' : 'librivox';
        const catalogId = typeof book.catalogId === 'string' ? book.catalogId : id.replace(/^(librivox|gutenberg|nostr):/, '');
        if (!/^[a-z0-9][a-z0-9_-]{0,159}$/i.test(catalogId)) continue;
        if (bookSource === 'nostr' && !parseNostrAudiobookCatalogId(catalogId)) continue;
        if (typeof book.title !== 'string' || typeof book.author !== 'string') continue;
        const key = `${bookSource}:${catalogId}`;
        legacyBookKeys.set(id, key);
        books[key] = {
          id: key,
          source: bookSource,
          catalogId,
          title: book.title,
          author: book.author,
          covers: Array.isArray(book.covers) ? book.covers.map(url => sanitizeUrl(url)).filter((url): url is string => !!url) : [],
          language: typeof book.language === 'string' ? book.language : undefined,
          duration: typeof book.duration === 'number' && Number.isFinite(book.duration) ? book.duration : undefined,
          sectionCount: typeof book.sectionCount === 'number' && Number.isFinite(book.sectionCount) ? book.sectionCount : 0,
        };
      }
    }
    const favoriteIds = Array.isArray(source.favoriteIds) ? source.favoriteIds.flatMap(id => {
      if (typeof id !== 'string') return [];
      const key = legacyBookKeys.get(id) ?? (books[id] ? id : undefined);
      return key ? [key] : [];
    }) : [];
    const collections = Array.isArray(source.collections) ? source.collections.flatMap(collection => {
      if (!collection || typeof collection.id !== 'string' || typeof collection.title !== 'string' || !Array.isArray(collection.audiobookIds)) return [];
      return [{
        id: collection.id,
        title: collection.title,
        audiobookIds: collection.audiobookIds.flatMap(id => {
          if (typeof id !== 'string') return [];
          const key = legacyBookKeys.get(id) ?? (books[id] ? id : undefined);
          return key ? [key] : [];
        }),
      }];
    }) : [];
    return { books, favoriteIds, collections };
  } catch {
    return EMPTY_LIBRARY;
  }
}

function readStoredLibrary(key = STORAGE_KEY): AudiobookLibraryState {
  try {
    return typeof localStorage === 'undefined' ? EMPTY_LIBRARY : parseAudiobookLibrary(localStorage.getItem(key));
  } catch {
    return EMPTY_LIBRARY;
  }
}

let activeOwner: string | null = null;
let snapshot = readStoredLibrary();

export function activateAudiobookLibraryOwner(pubkey: string | undefined): void {
  const nextOwner = pubkey ?? null;
  if (activeOwner === nextOwner) return;
  try {
    if (typeof localStorage === 'undefined') return;
    if (activeOwner) localStorage.setItem(accountStorageKey(activeOwner), JSON.stringify(snapshot));
    else if (!localStorage.getItem(STORAGE_OWNER_KEY)) localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));

    if (nextOwner) {
      const key = accountStorageKey(nextOwner);
      const saved = localStorage.getItem(key);
      if (saved) snapshot = parseAudiobookLibrary(saved);
      else {
        // Migrate legacy browser-only data only once, not from another signed-in account.
        const previousOwner = localStorage.getItem(STORAGE_OWNER_KEY);
        snapshot = previousOwner && previousOwner !== nextOwner ? EMPTY_LIBRARY : readStoredLibrary();
        localStorage.setItem(key, JSON.stringify(snapshot));
      }
      localStorage.setItem(STORAGE_OWNER_KEY, nextOwner);
    } else {
      snapshot = readStoredLibrary();
    }
    activeOwner = nextOwner;
  } catch {
    activeOwner = nextOwner;
    snapshot = EMPTY_LIBRARY;
  }
  listeners.forEach(listener => listener());
}

function getSnapshot(): AudiobookLibraryState {
  return snapshot;
}

export function getAudiobookLibrarySnapshot(): AudiobookLibraryState {
  return snapshot;
}

export function replaceAudiobookLibrary(state: AudiobookLibraryState): void {
  updateLibrary(() => state);
}

function getServerSnapshot(): AudiobookLibraryState {
  return EMPTY_LIBRARY;
}

export function subscribeAudiobookLibrary(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    const key = activeOwner ? accountStorageKey(activeOwner) : STORAGE_KEY;
    if (event.key === key) {
      snapshot = parseAudiobookLibrary(event.newValue);
      listeners.forEach(notify => notify());
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function audiobookPath(book: Pick<SavedAudiobook, 'id' | 'source' | 'catalogId'>): string {
  const source = book.source ?? 'librivox';
  const id = book.catalogId ?? book.id.replace(/^(librivox|gutenberg|nostr):/, '');
  if (source === 'nostr') return `/audiobooks/nostr/${encodeURIComponent(id)}`;
  return source === 'gutenberg' ? `/audiobooks/gutenberg/${encodeURIComponent(id)}` : `/audiobooks/${encodeURIComponent(id)}`;
}

function libraryKey(book: SavedAudiobook): string {
  const source = book.source ?? 'librivox';
  const catalogId = book.catalogId ?? book.id.replace(/^(librivox|gutenberg|nostr):/, '');
  return `${source}:${catalogId}`;
}

function updateLibrary(updater: (current: AudiobookLibraryState) => AudiobookLibraryState): void {
  snapshot = updater(snapshot);
  try {
    localStorage.setItem(activeOwner ? accountStorageKey(activeOwner) : STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Keep the current session state usable if browser storage is unavailable.
  }
  listeners.forEach(listener => listener());
}

export function useAudiobookLibrary() {
  const { user } = useCurrentUser();
  useEffect(() => {
    activateAudiobookLibraryOwner(user?.pubkey);
  }, [user?.pubkey]);
  const library = useSyncExternalStore(subscribeAudiobookLibrary, getSnapshot, getServerSnapshot);

  function toggleFavorite(book: SavedAudiobook): void {
    const key = libraryKey(book);
    updateLibrary(current => {
      const favoriteIds = current.favoriteIds.includes(key)
        ? current.favoriteIds.filter(id => id !== key)
        : [...current.favoriteIds, key];
      return { ...current, books: { ...current.books, [key]: { ...book, id: key, source: book.source ?? 'librivox', catalogId: book.catalogId ?? book.id } }, favoriteIds };
    });
  }

  function createCollection(title: string): string {
    const id = `audiobook-collection-${crypto.randomUUID()}`;
    updateLibrary(current => ({ ...current, collections: [...current.collections, { id, title: title.trim(), audiobookIds: [] }] }));
    return id;
  }

  function toggleInCollection(collectionId: string, book: SavedAudiobook): void {
    const key = libraryKey(book);
    updateLibrary(current => ({
      ...current,
      books: { ...current.books, [key]: { ...book, id: key, source: book.source ?? 'librivox', catalogId: book.catalogId ?? book.id } },
      collections: current.collections.map(collection => collection.id !== collectionId ? collection : {
        ...collection,
        audiobookIds: collection.audiobookIds.includes(key)
          ? collection.audiobookIds.filter(id => id !== key)
          : [...collection.audiobookIds, key],
      }),
    }));
  }

  function removeFromCollection(collectionId: string, bookId: string): void {
    updateLibrary(current => ({
      ...current,
      collections: current.collections.map(collection => collection.id === collectionId
        ? { ...collection, audiobookIds: collection.audiobookIds.filter(id => id !== bookId) }
        : collection),
    }));
  }

  function deleteCollection(collectionId: string): void {
    updateLibrary(current => ({ ...current, collections: current.collections.filter(collection => collection.id !== collectionId) }));
  }

  const favoriteBooks = library.favoriteIds.map(id => library.books[id]).filter((book): book is SavedAudiobook => !!book);

  return {
    favoriteBooks,
    savedBooks: Object.values(library.books).length ? Object.values(library.books) : EMPTY_SAVED_BOOKS,
    collections: library.collections,
    getBook: (id: string) => library.books[id.includes(':') ? id : `librivox:${id}`],
    isFavorite: (id: string, source: AudiobookSource = 'librivox') => library.favoriteIds.includes(id.includes(':') ? id : `${source}:${id}`),
    isSaved: (id: string, source: AudiobookSource = 'librivox') => {
      const key = id.includes(':') ? id : `${source}:${id}`;
      return library.favoriteIds.includes(key) || library.collections.some(collection => collection.audiobookIds.includes(key));
    },
    isInCollection: (collectionId: string, bookId: string) => !!library.collections.find(collection => collection.id === collectionId)?.audiobookIds.includes(bookId.includes(':') ? bookId : `librivox:${bookId}`),
    booksInCollection: (collectionId: string) => {
      const collection = library.collections.find(item => item.id === collectionId);
      return (collection?.audiobookIds ?? []).map(id => library.books[id]).filter((book): book is SavedAudiobook => !!book);
    },
    toggleFavorite,
    createCollection,
    toggleInCollection,
    removeFromCollection,
    deleteCollection,
  };
}
