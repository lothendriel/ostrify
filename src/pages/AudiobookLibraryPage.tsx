import { Link, useParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { BookOpen, Heart, ListMusic, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { audiobookPath, useAudiobookLibrary, type SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { useAudiobookLibrarySync } from '@/hooks/useAudiobookLibrarySync';
import { AudiobookCover } from '@/components/music/AudiobookCover';
import { usePlayer } from '@/hooks/usePlayer';

function AudiobookTile({ book, onRemove, removeLabel }: { book: SavedAudiobook; onRemove?: () => void; removeLabel?: string }) {
  const player = usePlayer();
  const isPlaying = player.isPlaying && player.current?.kind === 'audiobook' && player.current.id.startsWith(`${book.id}:`);
  return <article data-playing={isPlaying} className="ostrify-audio-card group flex min-w-0 items-center gap-3 rounded-xl p-3">
    <Link to={audiobookPath(book)} className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline-2 focus-visible:outline-primary">
      <AudiobookCover book={book} className="size-14 shrink-0 rounded-lg bg-secondary" />
      <div className="min-w-0"><h3 className="truncate font-semibold group-hover:underline">{book.title}</h3><p className="truncate text-sm text-muted-foreground">{book.author}</p><p className="text-xs text-muted-foreground">{isPlaying ? 'Playing · ' : 'Audiobook · '}{book.sectionCount} chapters{book.language ? ` · ${book.language}` : ''}</p></div>
    </Link>
    {onRemove && <Button type="button" variant="ghost" size="icon" onClick={onRemove} aria-label={removeLabel ?? `Remove ${book.title}`}><Trash2 className="size-4" /></Button>}
  </article>;
}

export default function AudiobookLibraryPage() {
  const { id } = useParams<{ id: string }>();
  const library = useAudiobookLibrary();
  const sync = useAudiobookLibrarySync();
  const collection = library.collections.find(item => item.id === id);
  const collectionBooks = id ? library.booksInCollection(id) : [];
  const favoriteIds = new Set(library.favoriteBooks.map(book => book.id));
  const favoriteSection = (id ? collectionBooks : library.favoriteBooks).filter(book => favoriteIds.has(book.id));
  const savedSection = (id ? collectionBooks : []).filter(book => !favoriteIds.has(book.id));

  useSeoMeta({ title: id ? `${collection?.title ?? 'Audiobook Collection'} — Ostrify` : 'Saved Audiobooks — Ostrify' });

  return <div className="space-y-8 p-4 sm:p-6">
    <header className="rounded-xl bg-gradient-to-br from-rose-950 via-violet-950 to-card p-6 sm:p-8">
      <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-rose-200"><Heart className="size-4" /> Your audiobook library</p>
      <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{collection?.title ?? (id ? 'Audiobook Collection' : 'Saved Audiobooks')}</h1>
      <p className="mt-2 text-muted-foreground">{collection ? `${collectionBooks.length} books in this collection` : 'Favorites and collections sync privately across devices when you sign in.'}</p>
      <div role="status" className="mt-4 rounded-lg border border-white/15 bg-black/20 p-4 text-sm text-white/90">
        {!sync.isSignedIn ? <p>Sign in with a Nostr account to sync your saved audiobooks privately across devices. Your browser-only saves are kept when you sign in.</p>
          : !sync.supportsEncryption ? <p>Your signer does not support NIP-44 encryption, which is needed to keep this library private while syncing. Your saved books remain available in this browser.</p>
            : !sync.hasReadRelays ? <p>Enable at least one read relay in Settings to load your private audiobook library.</p>
              : !sync.hasWriteRelays ? <p>Enable at least one write relay in Settings to publish audiobook library updates.</p>
                : sync.isLoading ? <p>Checking your encrypted audiobook library on your relays…</p>
                : sync.isError || sync.publishError ? <div><p>Private sync could not finish: {sync.publishError ?? (sync.error instanceof Error ? sync.error.message : 'Relay query failed.')}</p><p className="mt-1">Your saved books remain on this device.</p><div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => sync.requestSync()}>Try again</Button><Button size="sm" variant="outline" asChild><Link to="/settings?tab=relays">Relay settings</Link></Button></div></div>
                  : sync.isPartial ? <div><p>Some library relays did not finish. Available books are shown, but publishing is paused to avoid overwriting a newer copy. Retry or check your relay settings.</p>{sync.incompleteRelays.length > 0 && <p className="mt-2 break-all text-xs">Unavailable: {sync.incompleteRelays.join(', ')}</p>}<div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => sync.requestSync()}>Retry relay check</Button><Button size="sm" variant="outline" asChild><Link to="/settings?tab=relays">Relay settings</Link></Button></div></div>
                    : <div><p>Your library is stored as NIP-44-encrypted data on your write relays. Sign in with the same account in another browser to restore it.</p><Button className="mt-2" size="sm" variant="secondary" onClick={() => sync.requestSync()}>Sync now</Button></div>}
      </div>
    </header>

    {id && !collection ? <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{sync.isLoading ? 'Loading collection…' : sync.isPartial || sync.isError || !sync.hasReadRelays ? 'This collection may not have loaded yet. Check your sync status above.' : 'Collection not found.'}</p> : <>
    {!id && <section className="space-y-3"><h2 className="flex items-center gap-2 text-2xl font-bold"><ListMusic className="size-5" /> Collections</h2>
      {library.collections.length ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{library.collections.map(item => <div key={item.id} className="ostrify-audio-card flex items-center gap-3 rounded-xl p-4">
        <Link to={`/audiobook-library/${encodeURIComponent(item.id)}`} className="min-w-0 flex-1 focus-visible:outline-2 focus-visible:outline-primary"><h3 className="truncate font-semibold hover:underline">{item.title}</h3><p className="text-sm text-muted-foreground">{item.audiobookIds.length} books</p></Link>
        <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${item.title}`} onClick={() => { sync.requestSyncSoon(); library.deleteCollection(item.id); }}><Trash2 className="size-4" /></Button>
      </div>)}</div> : <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">Create a collection from an audiobook’s Save menu to organize books here.</p>}
    </section>}

    <section className="space-y-3"><h2 className="flex items-center gap-2 text-2xl font-bold"><Heart className="size-5" />{collection ? 'Favorites in this collection' : 'Favorite Audiobooks'}</h2>
      {favoriteSection.length ? <div className="grid gap-2 sm:grid-cols-2">{favoriteSection.map(book => <AudiobookTile key={book.id} book={book} onRemove={() => { sync.requestSyncSoon(); library.toggleFavorite(book); }} removeLabel={`Remove ${book.title} from favorites`} />)}</div> : <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{collection ? 'No favorites from this collection yet.' : 'Favorite an audiobook from its Save menu and it will appear here.'}</p>}
    </section>

    {collection && <section className="space-y-3"><h2 className="flex items-center gap-2 text-2xl font-bold"><BookOpen className="size-5" />Other books in this collection</h2>
      {savedSection.length ? <div className="grid gap-2 sm:grid-cols-2">{savedSection.map(book => <AudiobookTile key={book.id} book={book} onRemove={() => { sync.requestSyncSoon(); library.removeFromCollection(collection.id, book.id); }} removeLabel={`Remove ${book.title} from collection`} />)}</div> : <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">No other books in this collection yet.</p>}
    </section>}

    {!id && <section className="space-y-3"><h2 className="flex items-center gap-2 text-2xl font-bold"><BookOpen className="size-5" />Recently saved audiobooks</h2>
      {library.savedBooks.length ? <div className="grid gap-2 sm:grid-cols-2">{library.savedBooks.map(book => <AudiobookTile key={book.id} book={book} />)}</div> : <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">Audiobooks you favorite or add to a collection will also be easy to reopen here.</p>}
    </section>}
    </>}
  </div>;
}
