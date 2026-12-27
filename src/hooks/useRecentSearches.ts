import { useCallback, useSyncExternalStore } from 'react';

/**
 * Recent searches, stored in this browser only and kept per account. They are never published and
 * never leave the device. Queries containing a Nostr secret key are not stored.
 */

const STORAGE_PREFIX = 'ostrify-recent-searches:v1:';
export const RECENT_SEARCH_LIMIT = 8;
const GUEST_OWNER = 'guest';
const EMPTY: RecentSearch[] = [];

export interface RecentSearch {
  query: string;
  /** When the search was made, in milliseconds since the epoch. */
  at: number;
}

export function recentSearchesKey(owner: string | undefined): string {
  return `${STORAGE_PREFIX}${owner?.trim() || GUEST_OWNER}`;
}

function read(owner: string): RecentSearch[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(recentSearchesKey(owner)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const searches: RecentSearch[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const { query, at } = entry as Record<string, unknown>;
      if (typeof query !== 'string' || !query.trim() || query.length > 120 || /nsec1[02-9ac-hj-np-z]{8,}/i.test(query)) continue;
      if (searches.some(search => search.query === query)) continue;
      searches.push({ query, at: typeof at === 'number' && Number.isFinite(at) ? at : 0 });
      if (searches.length >= RECENT_SEARCH_LIMIT) break;
    }
    return searches;
  } catch {
    return [];
  }
}

const snapshots = new Map<string, RecentSearch[]>();
const listeners = new Set<() => void>();

function snapshot(owner: string): RecentSearch[] {
  let value = snapshots.get(owner);
  if (!value) {
    value = read(owner);
    snapshots.set(owner, value);
  }
  return value;
}

function write(owner: string, next: RecentSearch[]) {
  snapshots.set(owner, next);
  try {
    localStorage.setItem(recentSearchesKey(owner), JSON.stringify(next));
  } catch {
    // The list still works for this session if browser storage is unavailable.
  }
  listeners.forEach(listener => listener());
}

/** Remember a search, most recent first. Re-searching a term moves it back to the top. */
export function rememberRecentSearch(owner: string | undefined, query: string): void {
  const term = query.trim();
  if (term.length < 2 || term.length > 120 || /nsec1[02-9ac-hj-np-z]{8,}/i.test(term)) return;
  const key = owner?.trim() || GUEST_OWNER;
  write(key, [{ query: term, at: Date.now() }, ...snapshot(key).filter(search => search.query !== term)].slice(0, RECENT_SEARCH_LIMIT));
}

export function removeRecentSearch(owner: string | undefined, query: string): void {
  const key = owner?.trim() || GUEST_OWNER;
  write(key, snapshot(key).filter(search => search.query !== query));
}

export function clearRecentSearches(owner: string | undefined): void {
  const key = owner?.trim() || GUEST_OWNER;
  write(key, []);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getServerSnapshot(): RecentSearch[] {
  return EMPTY;
}

/** Recent searches for the signed-in account (or this browser, when signed out). */
export function useRecentSearches(owner: string | undefined) {
  const key = owner?.trim() || GUEST_OWNER;
  const searches = useSyncExternalStore(subscribe, () => snapshot(key), getServerSnapshot);
  const remember = useCallback((query: string) => rememberRecentSearch(owner, query), [owner]);
  const remove = useCallback((query: string) => removeRecentSearch(owner, query), [owner]);
  const clear = useCallback(() => clearRecentSearches(owner), [owner]);
  return { searches, remember, remove, clear };
}
