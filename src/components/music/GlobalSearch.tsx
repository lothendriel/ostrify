import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { BookOpen, Disc3, Mic, Music2, Radio, Search, UserRound, X } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import type { Track } from '@/lib/music';
import { audiobookPath, useAudiobookLibrary, type SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { usePlayer } from '@/hooks/usePlayer';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { sanitizeUrl } from '@/lib/sanitize';
import { isMockPodcastTitle } from '@/hooks/usePodcasts';
import { useDebouncedSearchTerm, useSearchSources } from '@/hooks/useSearchSources';

import { radioStationTrack } from '@/lib/radio';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import { useQueryCacheVersion } from '@/hooks/useQueryCacheVersion';

type SuggestionKind = 'Song' | 'Podcast episode' | 'Audiobook' | 'Artist' | 'User' | 'Publisher' | 'Live radio';
interface Suggestion {
  id: string;
  title: string;
  subtitle: string;
  kind: SuggestionKind;
  image?: string;
  searchText?: string;
  track?: Track;
  href?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isTrack(value: unknown): value is Track {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string' && typeof value.title === 'string' &&
    typeof value.url === 'string' && !!sanitizeUrl(value.url) && typeof value.pubkey === 'string' &&
    Array.isArray(value.topics) && value.topics.every(topic => typeof topic === 'string') &&
    (value.kind === 'music' || value.kind === 'podcast' || value.kind === 'audiobook');
}

function cachedTracks(value: unknown): Track[] {
  if (Array.isArray(value)) return value.flatMap(item => {
    if (isTrack(item)) return [item];
    if (isRecord(item) && isTrack(item.track)) return [item.track];
    return [];
  });
  if (!isRecord(value)) return [];
  if (Array.isArray(value.tracks)) return value.tracks.filter(isTrack);
  if (Array.isArray(value.pages)) return value.pages.flatMap(page => cachedTracks(page));
  return [];
}

function cachedProfileName(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.metadata)) return undefined;
  const metadata = value.metadata;
  return (typeof metadata.display_name === 'string' && metadata.display_name.trim()) ||
    (typeof metadata.name === 'string' && metadata.name.trim()) || undefined;
}

function asNpub(pubkey: string): string | undefined {
  try { return nip19.npubEncode(pubkey); } catch { return undefined; }
}

function trackSuggestion(track: Track): Suggestion {
  return {
    id: `track:${track.id}`,
    title: track.title,
    subtitle: track.artist || track.album || (track.source ? `${track.source} catalog` : 'Recently loaded audio'),
    searchText: `${track.album ?? ''} ${track.topics.join(' ')}`,
    kind: track.kind === 'podcast' ? 'Podcast episode' : track.kind === 'audiobook' ? 'Audiobook' : 'Song',
    image: track.image,
    track,
  };
}

/** Matches a suggestion by its name and details, not by its kind label. */
function matches(suggestion: Suggestion, query: string): boolean {
  return matchesQuery(`${suggestion.title} ${suggestion.subtitle} ${suggestion.searchText ?? ''}`, query);
}

function matchesQuery(haystack: string, query: string): boolean {
  const text = haystack.toLocaleLowerCase();
  return query.split(/\s+/).filter(Boolean).every(part => text.includes(part));
}

const ICONS = {
  Song: Music2,
  'Podcast episode': Mic,
  Audiobook: BookOpen,
  Artist: Disc3,
  User: UserRound,
  Publisher: UserRound,
  'Live radio': Radio,
};

export function GlobalSearch() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const player = usePlayer();
  const audiobookLibrary = useAudiobookLibrary();
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get('q') ?? '');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const debouncedQuery = useDebouncedSearchTerm(query);
  // Same hook as the results page, so the dropdown and the page always agree on matches.
  const results = useSearchSources(debouncedQuery, { includeLoadedPool: true });
  const cacheVersion = useQueryCacheVersion(client);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>();

  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const routeQuery = location.pathname === '/search' ? searchParams.get('q') ?? '' : '';
    if (routeQuery !== query) {
      setQuery(routeQuery);
      setOpen(false);
    }
  }, [location.pathname, location.search]);

  const suggestions = useMemo(() => {
    const q = debouncedQuery.toLocaleLowerCase();
    if (q.length < 2) return [];
    const candidates: Suggestion[] = [];

    // Audio from relays and the loaded pool, Wavlake tracks, and podcast episodes.
    for (const track of results.audio) candidates.push(trackSuggestion(track));
    for (const track of results.wavlakeTracks) if (!results.audio.some(item => item.id === track.id)) candidates.push(trackSuggestion(track));
    for (const track of results.podcastEpisodes) candidates.push(trackSuggestion(track));

    for (const item of results.wavlakeItems) {
      if (item.type !== 'artist') continue;
      candidates.push({ id: `wavlake-artist:${item.id}`, title: item.title, subtitle: 'Wavlake artist', kind: 'Artist', image: item.image, href: `/wavlake/artist/${encodeURIComponent(item.id)}` });
    }

    for (const show of results.podcastShows) {
      candidates.push({
        id: `podcast-publisher:${show.id}`, title: show.title,
        subtitle: show.publisher ?? 'Podcast show',
        kind: 'Publisher', image: show.image,
        searchText: show.description ?? '',
        href: `/podcasts?source=directory&show=${encodeURIComponent(show.id)}`,
      });
      if (show.publisher?.trim()) {
        candidates.push({ id: `podcast-publisher-name:${show.id}`, title: show.publisher, subtitle: `Publisher of ${show.title}`, kind: 'Publisher', image: show.image, searchText: show.title, href: publisherHref(show.publisher) });
      }
    }

    for (const book of results.books) {
      candidates.push({ id: `book:${book.id}`, title: book.title, subtitle: book.author, kind: 'Audiobook', image: book.covers[0], href: audiobookPath(book) });
    }
    for (const book of audiobookLibrary.savedBooks) {
      if (!matchesQuery(`${book.title} ${book.author}`, q)) continue;
      candidates.push({ id: `book:${book.id}`, title: book.title, subtitle: book.author, kind: 'Audiobook', image: book.covers[0], href: audiobookPath(book) });
    }

    for (const person of results.people) {
      const npub = asNpub(person.pubkey);
      if (npub) candidates.push({ id: `directory:${person.pubkey}`, title: person.name, subtitle: 'Ostrify directory', kind: 'User', href: `/${npub}`, image: person.picture });
    }

    for (const station of results.radio) {
      candidates.push({
        id: `radio:${station.id}`, title: station.name, subtitle: station.location || 'Live radio',
        kind: 'Live radio', image: station.image,
        href: '/search?q=' + encodeURIComponent(station.name),
        track: station.url && sanitizeUrl(station.url) ? radioStationTrack(station) : undefined,
      });
    }

    // Artists and publishers inferred from the loaded audio.
    const artists = new Map<string, Suggestion>();
    const publishers = new Map<string, Suggestion>();
    for (const track of [...results.audio, ...results.wavlakeTracks]) {
      if (track.artist?.trim()) {
        const key = track.artistId ? `wavlake:${track.artistId}` : track.artistPubkey ? `nostr:${track.artistPubkey}` : `name:${track.artist.toLocaleLowerCase()}`;
        const href = track.artistId
          ? `/wavlake/artist/${encodeURIComponent(track.artistId)}`
          : track.artistPubkey
            ? `/artist/${asNpub(track.artistPubkey)}`
            : `/search?q=${encodeURIComponent(track.artist)}`;
        if (!href.includes('/undefined')) artists.set(key, {
          id: `artist:${key}`, title: track.artist, subtitle: track.artistId ? 'Wavlake artist' : 'Artist in loaded audio',
          searchText: `${track.album ?? ''} ${track.topics.join(' ')}`,
          kind: 'Artist', image: track.image, href,
        });
      }
      if (track.pubkey && /^[0-9a-f]{64}$/i.test(track.pubkey)) {
        const key = track.pubkey.toLowerCase();
        const profileEntry = client.getQueryCache().find({ queryKey: ['nostr', 'author', key] });
        const name = cachedProfileName(profileEntry?.state.data) ?? `User ${key.slice(0, 8)}`;
        const npub = asNpub(key);
        publishers.set(key, { id: `publisher:${key}`, title: name, subtitle: 'Publisher of loaded audio', kind: 'Publisher', searchText: key, href: npub ? `/artist/${npub}` : undefined });
        candidates.push({ id: `user:${key}`, title: name, subtitle: 'Known publisher profile', kind: 'User', href: npub ? `/${npub}` : undefined, searchText: key });
      }
    }
    candidates.push(...artists.values(), ...publishers.values());

    // Known Nostr profiles already in the cache.
    for (const entry of client.getQueryCache().getAll()) {
      if (entry.queryKey[0] !== 'nostr' || entry.queryKey[1] !== 'author') continue;
      const pubkey = entry.queryKey[2];
      if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) continue;
      const name = cachedProfileName(entry.state.data);
      const npub = asNpub(pubkey);
      if (!name || !npub) continue;
      candidates.push({ id: `user:${pubkey}`, title: name, subtitle: 'Known Nostr profile', kind: 'User', href: `/${npub}` });
    }

    const unique = new Map<string, Suggestion>();
    for (const item of candidates) if (matches(item, q) && !unique.has(item.id)) unique.set(item.id, item);
    const order: SuggestionKind[] = ['Song', 'Podcast episode', 'Audiobook', 'Live radio', 'Artist', 'User', 'Publisher'];
    const queryStart = q.split(/\s+/)[0];
    const ordered = [...unique.values()].sort((a, b) => {
      const aTitleStarts = a.title.toLocaleLowerCase().startsWith(queryStart) ? 0 : 1;
      const bTitleStarts = b.title.toLocaleLowerCase().startsWith(queryStart) ? 0 : 1;
      return aTitleStarts - bTitleStarts || order.indexOf(a.kind) - order.indexOf(b.kind) || a.title.localeCompare(b.title);
    });
    const selected = new Map<string, Suggestion>();
    for (const item of ordered) {
      if ((item.kind === 'Song' || item.kind === 'Podcast episode' || item.kind === 'Audiobook' || item.kind === 'Live radio') && [...selected.values()].filter(value => value.kind === item.kind).length >= 3) continue;
      if (selected.size >= 8) break;
      selected.set(item.id, item);
    }
    return [...selected.values()];
  // cacheVersion intentionally causes a fresh read of already-cached queries when they update.
  }, [client, debouncedQuery, audiobookLibrary.savedBooks, results, cacheVersion]);

  const showDropdown = open && query.trim().length >= 2;
  const activeOptionId = activeIndex < 0 ? undefined : activeIndex < suggestions.length ? `global-search-option-${activeIndex}` : 'global-search-all-results';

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

  function openSuggestion(suggestion: Suggestion) {
    if (suggestion.track) player.playTrack(suggestion.track);
    else if (suggestion.href) navigate(suggestion.href);
    setOpen(false);
    updateQuery('');
  }

  function searchAll() {
    const term = query.trim();
    if (!term) return;
    navigate(`/search?q=${encodeURIComponent(term)}`);
    setOpen(false);
  }

  function updateQuery(value: string) {
    setQuery(value);
    setActiveIndex(-1);
    if (location.pathname === '/search') {
      const term = value.trim();
      navigate(term ? `/search?q=${encodeURIComponent(term)}` : '/search', { replace: true });
    }
  }

  function activateSelectedSuggestion() {
    const focusedOption = document.activeElement?.closest<HTMLElement>('[role="option"]');
    const optionIndex = focusedOption?.id.startsWith('global-search-option-')
      ? Number(focusedOption.id.slice('global-search-option-'.length))
      : focusedOption?.id === 'global-search-all-results' ? suggestions.length : activeIndex;
    if (optionIndex >= 0 && optionIndex < suggestions.length && suggestions[optionIndex]) openSuggestion(suggestions[optionIndex]);
    else searchAll();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && showDropdown) {
      event.preventDefault();
      setActiveIndex(index => Math.min(index + 1, suggestions.length));
    } else if (event.key === 'ArrowUp' && showDropdown) {
      event.preventDefault();
      setActiveIndex(index => Math.max(index - 1, -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (showDropdown) activateSelectedSuggestion();
      else searchAll();
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div className="relative min-w-0 w-full max-w-xl" onBlur={event => {
      const next = event.relatedTarget;
      if (next instanceof Node && document.getElementById('global-search-suggestions')?.contains(next)) return;
      if (!event.currentTarget.contains(next)) setOpen(false);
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
          aria-activedescendant={showDropdown ? activeOptionId : undefined}
          role="combobox"
          maxLength={120}
          className="h-10 rounded-xl border-brand-violet/25 bg-background/70 pl-9 pr-9 text-sm shadow-sm focus-visible:border-brand-violet"
          ref={inputRef}
        />
        {query && <button type="button" onClick={() => { updateQuery(''); setOpen(false); }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary" aria-label="Clear search"><X className="size-4" /></button>}
      </div>
      {showDropdown && createPortal(<div id="global-search-suggestions" role="listbox" aria-label="Quick search suggestions" className="fixed z-[100] max-h-[min(70vh,28rem)] overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-xl" style={dropdownStyle}>
        {suggestions.map((suggestion, index) => {
          const Icon = ICONS[suggestion.kind];
          const image = sanitizeUrl(suggestion.image);
          const groupHeading = index === 0 || suggestion.kind !== suggestions[index - 1]?.kind;
          return <div key={suggestion.id}>
            {groupHeading && <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{suggestion.kind}s</p>}
            <button
            id={`global-search-option-${index}`}
            type="button"
            role="option"
            aria-selected={activeIndex === index}
            onMouseDown={event => event.preventDefault()}
            onFocus={() => setActiveIndex(index)}
            onClick={() => openSuggestion(suggestion)}
            className={cn('flex w-full min-w-0 items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary', activeIndex === index && 'bg-accent')}
          >
            <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary">{image ? <img src={image} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Icon className="size-5 text-muted-foreground" />}</div>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{suggestion.title}</span><span className="block truncate text-xs text-muted-foreground">{suggestion.subtitle}</span></span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{suggestion.kind}</span>
            </button>
          </div>;
        })}
        {suggestions.length === 0 && <p className="px-3 py-4 text-center text-sm text-muted-foreground">No matches in the data Ostrify has loaded so far.</p>}
        <button id="global-search-all-results" type="button" role="option" aria-selected={activeIndex === suggestions.length} onMouseDown={event => event.preventDefault()} onFocus={() => setActiveIndex(suggestions.length)} onClick={searchAll} className={cn('mt-1 flex w-full items-center gap-3 rounded-lg border-t border-border px-3 py-3 text-left text-sm font-medium text-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary', activeIndex === suggestions.length && 'bg-accent')}>
          <Search className="size-4" /> See all results for “{query.trim()}”
        </button>
      </div>, document.body)}
    </div>
  );
}

/** Publisher suggestions open the publisher's artist page when a Nostr identity is known, otherwise a name search. */
function publisherHref(name: string, npub?: string): string {
  return npub ? `/artist/${npub}` : `/search?q=${encodeURIComponent(name)}`;
}

function cachedShowResults(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value) || !Array.isArray(value.pages)) return [];
  return value.pages.flatMap(page => isRecord(page) && Array.isArray(page.shows) ? page.shows.filter(isRecord) : []);
}

function cachedBooks(value: unknown): SavedAudiobook[] {
  if (!isRecord(value) || !Array.isArray(value.pages)) return [];
  return value.pages.flatMap(page => {
    if (!isRecord(page) || !Array.isArray(page.books)) return [];
    return page.books.filter((book): book is SavedAudiobook => isRecord(book) && typeof book.id === 'string' && typeof book.title === 'string' && typeof book.author === 'string' && Array.isArray(book.covers));
  });
}
