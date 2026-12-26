import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, type Location } from 'react-router-dom';
import { ArrowRight, History, RefreshCw, Search, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { MIN_SEARCH_LENGTH, useSearchSources } from '@/hooks/useSearchSources';
import { detectNip19 } from '@/lib/searchIdentifiers';
import { highlightSearchTerms, parseSearchQuery, scoreSearchItem } from '@/lib/searchMatch';
import { cachedPicture, cachedProfileName, playSearchResult, type TopSearchResult } from '@/lib/searchResults';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlayer } from '@/hooks/usePlayer';
import { useQueryCacheVersion } from '@/hooks/useQueryCacheVersion';
import { useRecentSearches } from '@/hooks/useRecentSearches';
import type { DirectoryPerson } from '@/hooks/useOstrifyDirectory';
import { TopResultRow } from '@/components/search/TopResultRow';

/** Results listed in the dropdown, below any pasted Nostr identifier. */
const MAX_DROPDOWN_RESULTS = 8;
/** Source failures are only worth a retry line when nothing else matched. */
const ALL_RESULTS_ID = 'global-search-all-results';
const NIP19_ID = 'global-search-nip19';

/** Keys pressed in a field the user is typing into never trigger the search shortcut. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function isOpenDialog(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('[role="dialog"], [role="alertdialog"]');
}

/** True when typed or pasted text is a Nostr secret key. */
function isSecretKey(value: string): boolean {
  return detectNip19(value.trim())?.type === 'secret';
}

/** The query text of a search link. A secret key in a link is never shown in the search field. */
function queryOf(location: Location): string {
  if (location.pathname !== '/search') return '';
  const value = new URLSearchParams(location.search).get('q') ?? '';
  return isSecretKey(value) ? '' : value;
}

type DropdownOption =
  | { id: typeof NIP19_ID; kind: 'nip19'; href: string; label: string; value: string }
  | { id: string; kind: 'result'; result: TopSearchResult }
  | { id: typeof ALL_RESULTS_ID; kind: 'all' };

export function GlobalSearch() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const player = usePlayer();
  const { user } = useCurrentUser();
  const { searches: recentSearches, remember, remove, clear } = useRecentSearches(user?.pubkey);
  const [query, setQuery] = useState(() => queryOf(location));
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(-1);
  // Set when a secret key was pasted: the field is cleared and the notice below explains why.
  const [rejectedSecret, setRejectedSecret] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [syncedLocation, setSyncedLocation] = useState(location.pathname + location.search);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>();

  // Profiles already loaded in this browser add quick matches for people outside the directory.
  const cacheVersion = useQueryCacheVersion(client);
  const typedQuery = useMemo(() => parseSearchQuery(query), [query]);
  const extraPeople = useMemo<DirectoryPerson[]>(() => {
    if (!typedQuery.terms.length) return [];
    const people: DirectoryPerson[] = [];
    const seen = new Set<string>();
    for (const entry of client.getQueryCache().getAll()) {
      if (entry.queryKey[0] !== 'nostr' || entry.queryKey[1] !== 'author') continue;
      const pubkey = entry.queryKey[2];
      if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) continue;
      const key = pubkey.toLowerCase();
      const name = cachedProfileName(entry.state.data);
      if (!name || seen.has(key)) continue;
      seen.add(key);
      if (scoreSearchItem({ title: name }, typedQuery) === null) continue;
      people.push({ pubkey: key, name, picture: cachedPicture(entry.state.data) });
      if (people.length >= 8) break;
    }
    return people;
    // cacheVersion intentionally causes a fresh read of already-cached queries when they update.
  }, [client, typedQuery, cacheVersion]);

  // The raw text goes in: this hook owns the single debounce shared with the results page.
  const results = useSearchSources(query, { includeLoadedPool: true, includeLibrary: true, includeLyrics: true, extraPeople });
  const highlightTerms = useMemo(() => highlightSearchTerms(results.term), [results.term]);

  // Only route changes sync the field; typing updates the route separately below.
  const locationKey = location.pathname + location.search;
  if (syncedLocation !== locationKey) {
    setSyncedLocation(locationKey);
    const routeQuery = queryOf(location);
    if (routeQuery !== query) {
      setQuery(routeQuery);
      setCursor(-1);
      setOpen(false);
    }
  }

  // `/` and Ctrl/Cmd+K focus the search from anywhere, unless the user is typing or a dialog is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isSlash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey;
      const isSearchKey = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k';
      if (!isSlash && !isSearchKey) return;
      if (isTypingTarget(event.target) || isOpenDialog(event.target) || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.scrollIntoView({ block: 'nearest' });
      setOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const hasQuery = query.trim().length >= MIN_SEARCH_LENGTH && !rejectedSecret;
  const topResults = useMemo(() => results.topResults.slice(0, MAX_DROPDOWN_RESULTS), [results.topResults]);

  const options = useMemo<DropdownOption[]>(() => {
    if (!hasQuery) return [];
    const list: DropdownOption[] = [];
    if (results.nip19?.type === 'link') list.push({ id: NIP19_ID, kind: 'nip19', href: results.nip19.href, label: results.nip19.label, value: results.nip19.value });
    for (const result of topResults) list.push({ id: `global-search-option-${list.length}`, kind: 'result', result });
    // "See all results" has nothing to show when the text holds only a Nostr identifier.
    if (results.term) list.push({ id: ALL_RESULTS_ID, kind: 'all' });
    return list;
  }, [hasQuery, results.nip19, results.term, topResults]);

  const failedSources = useMemo(() => results.sources.filter(source => source.isError), [results.sources]);
  const remoteSources = results.sources.filter(source => source.id !== 'library' && source.id !== 'lyrics');
  const allUnavailable = results.term.length > 0 && remoteSources.length > 0 && remoteSources.every(source => source.isError) && topResults.length === 0;
  const showDropdown = open && (hasQuery || rejectedSecret || query.trim() === '');
  // The highlighted option is derived, so it stays valid as results arrive and the list changes.
  const activeIndex = options.length ? Math.min(cursor, options.length - 1) : -1;
  const activeOptionId = showDropdown && activeIndex >= 0 ? options[activeIndex]?.id : undefined;
  const busy = hasQuery && (results.isDebouncing || results.isSearching);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || !showDropdown) return;
    const updatePosition = () => {
      const rect = input.getBoundingClientRect();
      const compact = window.innerWidth < 640;
      const width = compact ? Math.max(rect.width, window.innerWidth - 24) : rect.width;
      const left = compact ? Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)) : rect.left;
      setDropdownStyle({ position: 'fixed', top: rect.bottom + 8, left, width });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [showDropdown]);

  // Arrow-key selection follows the highlighted row when the list scrolls.
  const activeDomId = activeOptionId;
  useEffect(() => {
    if (activeDomId) document.getElementById(activeDomId)?.scrollIntoView({ block: 'nearest' });
  }, [activeDomId]);

  function openResult(result: TopSearchResult) {
    remember(query);
    if (result.kind === 'lyrics' || !result.playable) {
      if (result.href) navigate(result.href);
      else return;
    } else {
      playSearchResult(player, result);
    }
    setOpen(false);
    updateQuery('');
  }

  function searchAll() {
    const term = query.trim();
    if (!term || rejectedSecret) return;
    remember(term);
    navigate(`/search?q=${encodeURIComponent(term)}`);
    setOpen(false);
  }

  function updateQuery(value: string) {
    setCursor(-1);
    // A secret key is cleared at once. It is never searched, shown in the address bar, or stored.
    if (isSecretKey(value)) {
      setRejectedSecret(true);
      setQuery('');
      return;
    }
    setRejectedSecret(false);
    setQuery(value);
    if (location.pathname === '/search') {
      const term = value.trim();
      navigate(term ? `/search?q=${encodeURIComponent(term)}` : '/search', { replace: true });
    }
  }

  function activateOption(index: number) {
    const option = options[index];
    if (!option) {
      searchAll();
      return;
    }
    if (option.kind === 'nip19') {
      navigate(option.href);
      setOpen(false);
      updateQuery('');
    } else if (option.kind === 'result') {
      openResult(option.result);
    } else {
      searchAll();
    }
  }

  async function retryFailed() {
    setRetrying(true);
    try {
      await Promise.all(failedSources.map(source => source.retry()));
    } finally {
      setRetrying(false);
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && showDropdown) {
      event.preventDefault();
      if (options.length) setCursor((activeIndex + 1) % options.length);
    } else if (event.key === 'ArrowUp' && showDropdown) {
      event.preventDefault();
      if (options.length) setCursor((activeIndex - 1 + options.length) % options.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (rejectedSecret) return;
      if (activeIndex >= 0 && options[activeIndex]) activateOption(activeIndex);
      // A bare pasted identifier opens its page; one with other words searches for those words.
      else if (results.nip19?.type === 'link' && !results.term) activateOption(0);
      else searchAll();
    } else if (event.key === 'Escape') {
      setOpen(false);
      setRejectedSecret(false);
    }
  }

  const renderRecent = () => <div>
    <div className="flex items-center justify-between px-3 pb-1 pt-2">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Recent searches</p>
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { clear(); setOpen(false); }} className="rounded px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">Clear</button>
    </div>
    {recentSearches.map(search => <div key={search.query} className="group flex items-center rounded-lg hover:bg-accent focus-within:bg-accent">
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { remember(search.query); setOpen(false); setQuery(search.query); navigate(`/search?q=${encodeURIComponent(search.query)}`); }} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-primary">
        <History className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{search.query}</span>
      </button>
      <button type="button" aria-label={`Remove “${search.query}” from recent searches`} onMouseDown={event => event.preventDefault()} onClick={() => remove(search.query)} className="mr-2 rounded p-1 text-muted-foreground opacity-60 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary group-hover:opacity-100"><X className="size-3.5" aria-hidden="true" /></button>
    </div>)}
  </div>;

  return (
    <div className="relative min-w-0 w-full max-w-xl" onBlur={event => {
      const next = event.relatedTarget;
      if (next instanceof Node && document.getElementById('global-search-suggestions')?.contains(next)) return;
      if (!event.currentTarget.contains(next)) {
        setOpen(false);
        setRejectedSecret(false);
      }
    }}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={event => updateQuery(event.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search songs, podcasts, books, artists, people…"
          aria-label="Search Ostrify"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          aria-controls="global-search-suggestions"
          aria-activedescendant={activeOptionId}
          role="combobox"
          maxLength={120}
          className="h-10 rounded-xl border-brand-violet/25 bg-background/70 pl-9 pr-9 text-sm shadow-sm focus-visible:border-brand-violet"
          ref={inputRef}
        />
        {query && <button type="button" onClick={() => { updateQuery(''); setOpen(false); }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary" aria-label="Clear search"><X className="size-4" /></button>}
      </div>
      {showDropdown && createPortal(<div id="global-search-suggestions" role={rejectedSecret ? undefined : 'listbox'} aria-label={rejectedSecret ? undefined : hasQuery ? 'Search suggestions' : 'Recent searches'} className="fixed z-[100] max-h-[min(70vh,28rem)] overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-xl" style={dropdownStyle}>
        {rejectedSecret && <p role="alert" className="flex items-start gap-2 px-3 py-4 text-sm text-muted-foreground"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" /><span>That looks like a Nostr <strong className="font-semibold text-foreground">secret key</strong>, so it was cleared. It was not searched, stored, or sent anywhere. Ostrify never needs your secret key to search.</span></p>}
        {!hasQuery && !rejectedSecret && (recentSearches.length ? renderRecent() : <p className="px-3 py-4 text-center text-sm text-muted-foreground">Search songs, podcasts, audiobooks, artists, and people.</p>)}
        {hasQuery && results.nip19?.type === 'invalid' && <p role="status" className="flex items-start gap-2 px-3 py-3 text-sm text-muted-foreground"><TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" /><span>That {results.nip19.prefix} identifier isn’t valid. Showing search results for the rest instead.</span></p>}
        {options.map((option, index) => {
          const active = activeIndex === index;
          if (option.kind === 'nip19') {
            return <div key={option.id} id={option.id} role="option" aria-selected={active} onMouseDown={event => event.preventDefault()} onClick={() => activateOption(index)} className={cn('flex cursor-pointer items-center gap-3 rounded-lg p-2 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:outline-primary', active && 'bg-accent')}>
              <Search className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{option.label}</span><span className="block truncate font-mono text-xs text-muted-foreground">{option.value}</span></span>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </div>;
          }
          if (option.kind === 'result') {
            return <TopResultRow key={option.id} id={option.id} asOption result={option.result} terms={highlightTerms} active={active} showSnippet onOpen={openResult} />;
          }
          return <div key={option.id} id={option.id} role="option" aria-selected={active} onMouseDown={event => event.preventDefault()} onClick={searchAll} className={cn('mt-1 flex cursor-pointer items-center gap-3 rounded-lg border-t border-border px-3 py-3 text-left text-sm font-medium text-primary transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:outline-primary', active && 'bg-accent')}>
            <Search className="size-4" aria-hidden="true" /> See all results for “{results.raw}”
          </div>;
        })}
        {hasQuery && busy && <p role="status" className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground"><span className="size-2 animate-pulse rounded-full bg-current motion-reduce:animate-none" aria-hidden="true" /> Searching more sources…</p>}
        {hasQuery && !busy && results.term && topResults.length === 0 && (allUnavailable
          ? <div role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">Search couldn’t reach any source right now. Check your connection and relays, then try again.</div>
          : <p className="px-3 py-4 text-center text-sm text-muted-foreground">No matches yet. Try fewer or different keywords, or see all results.</p>)}
        {hasQuery && failedSources.length > 0 && <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          <span>{failedSources.length === 1 ? `${failedSources[0].label} didn’t respond` : `${failedSources.length} sources didn’t respond`}</span>
          <button type="button" disabled={retrying} onMouseDown={event => event.preventDefault()} onClick={() => void retryFailed()} className="inline-flex shrink-0 items-center gap-1 rounded font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"><RefreshCw className={cn('size-3', retrying && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />{retrying ? 'Retrying…' : 'Retry'}</button>
        </div>}
        <span className="sr-only" aria-live="polite">{hasQuery ? `${topResults.length} suggestions. Use up and down arrows to choose, Enter to open.` : ''}</span>
      </div>, document.body)}
    </div>
  );
}
