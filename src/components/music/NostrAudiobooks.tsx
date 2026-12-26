import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { Ban, Flag, Pause, Play, Search, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TrackList } from '@/components/music/TrackList';
import { QueueCollectionActions } from '@/components/music/QueueCollectionActions';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';
import { AudiobookActions } from '@/components/music/AudiobookActions';
import { AudiobookCover } from '@/components/music/AudiobookCover';
import { ArtistLink } from '@/components/music/ArtistLink';
import { usePlayer } from '@/hooks/usePlayer';
import { usePageParam } from '@/hooks/usePageParam';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { audiobookPath, type SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { useNostrAudiobook, useNostrAudiobookCatalog } from '@/hooks/useNostrAudiobooks';
import { useAudiobookTakedownEditor, useReportAudiobook } from '@/hooks/useAudiobookTakedowns';
import { AUDIOBOOK_REPORT_MAX_LENGTH } from '@/lib/audiobookTakedowns';
import { isTrackFromAudiobook, parseNostrAudiobookCatalogId, type NostrAudiobook } from '@/lib/audiobooks';
import { formatDuration } from '@/lib/music';
import { RESULTS_PER_PAGE } from '@/lib/pagination';

function BookCard({ book }: { book: NostrAudiobook }) {
  const player = usePlayer();
  const isPlaying = player.isPlaying && isTrackFromAudiobook(player.current, book);
  return (
    <article data-playing={isPlaying} className="ostrify-audio-card min-w-0 rounded-xl p-3">
      <Link to={audiobookPath(book)} className="group block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        <div className="relative mb-3">
          <AudiobookCover book={book} className="aspect-square rounded-lg bg-gradient-to-br from-teal-800 to-emerald-950" />
          <span className="ostrify-card-label">Audiobook</span>
          {isPlaying && <span className="absolute bottom-2 left-2 rounded-full bg-black/85 px-2 py-1 text-[10px] font-semibold leading-none text-white">Playing</span>}
        </div>
        <p className="truncate font-semibold group-hover:underline">{book.title}</p>
        <p className="mt-1 truncate text-sm text-muted-foreground">{book.author}</p>
        <p className="mt-1 text-xs text-muted-foreground">Published on Nostr</p>
      </Link>
      <div className="mt-2 flex justify-end"><AudiobookActions book={book} compact /></div>
    </article>
  );
}

/** Audiobooks published by Ostrify users, shown as a tab next to the external catalogs. */
export function NostrAudiobookCatalog() {
  const { user } = useCurrentUser();
  const catalog = useNostrAudiobookCatalog();
  const [term, setTerm] = useState('');
  const [page, setPage] = usePageParam('page');
  const matches = useMemo(() => {
    const query = term.trim().toLocaleLowerCase();
    const books = catalog.data ?? [];
    return query ? books.filter(book => `${book.title} ${book.author} ${book.narrator ?? ''}`.toLocaleLowerCase().includes(query)) : books;
  }, [catalog.data, term]);
  const pageCount = Math.max(1, Math.ceil(matches.length / RESULTS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const books = matches.slice((currentPage - 1) * RESULTS_PER_PAGE, currentPage * RESULTS_PER_PAGE);

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <Search className="absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
            <Input value={term} onChange={event => { setTerm(event.target.value); setPage(1); }} aria-label="Search community audiobooks" placeholder="Search by title, author or narrator" className="h-11 pl-10" />
          </div>
          {user && <Button asChild className="publish-cta h-11 px-5"><Link to="/my-audiobooks"><Upload className="size-4" aria-hidden="true" /> Publish an audiobook</Link></Button>}
        </div>
        <p className="text-sm text-muted-foreground">
          Audiobooks published on Nostr by their narrators and rights holders. Publishers confirm they have the rights; use Report on a book’s page if something shouldn’t be here.
        </p>
      </section>
      <section className="space-y-4">
        <h2 className="text-2xl font-bold">Community audiobooks</h2>
        <PageStatusBadge issues={[...(catalog.isError ? [{ label: "Community audiobooks couldn't be loaded" }] : []), ...(catalog.truncated ? [{ label: "Some audiobooks may be missing — too many to load at once" }] : [])]} onRetry={() => catalog.refetch()} isRetrying={catalog.isFetching} />
        {catalog.isLoading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-label="Loading audiobooks">
            {Array.from({ length: 5 }, (_, index) => <div key={index} className="space-y-3"><Skeleton className="aspect-square rounded-lg" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/2" /></div>)}
          </div>
        ) : catalog.isError ? (
          <div role="status" className="rounded-lg border border-dashed p-6 text-sm">Unable to load community audiobooks from relays.</div>
        ) : !books.length ? (
          <div className="rounded-lg border border-dashed p-6 text-muted-foreground">{term.trim() ? 'No matching audiobooks were found.' : 'No audiobooks have been published yet.'}</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{books.map(book => <BookCard key={book.id} book={book} />)}</div>
            {pageCount > 1 && (
              <nav aria-label="Community audiobooks pagination" className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <Button type="button" variant="outline" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</Button>
                <p aria-live="polite" className="text-sm text-muted-foreground">Page {currentPage} of {pageCount}</p>
                <Button type="button" variant="outline" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button>
              </nav>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function ReportDialog({ book, open, onOpenChange }: { book: NostrAudiobook; open: boolean; onOpenChange: (open: boolean) => void }) {
  const report = useReportAudiobook();
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState(false);

  const send = async () => {
    try {
      await report.mutateAsync({ catalogId: book.catalogId, reason });
      setSent(true);
      setReason('');
    } catch { /* The error is shown below from the mutation state. */ }
  };

  return (
    <Dialog open={open} onOpenChange={next => { onOpenChange(next); if (!next) { setSent(false); report.reset(); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Report “{book.title}”</DialogTitle>
          <DialogDescription>
            Tell the moderators what’s wrong, for example that you hold the rights to this book or recording. Reports are sent privately to the moderators and are not public.
          </DialogDescription>
        </DialogHeader>
        {sent ? (
          <p role="status" className="text-sm">Report sent. The moderators will review it.</p>
        ) : (
          <>
            <Textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={AUDIOBOOK_REPORT_MAX_LENGTH} rows={4} aria-label="What is the problem?" placeholder="What is the problem?" />
            {report.isError && <p role="alert" className="text-sm text-destructive">{report.error.message}</p>}
          </>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{sent ? 'Close' : 'Cancel'}</Button>
          {!sent && <Button type="button" disabled={!reason.trim() || report.isPending} onClick={() => void send()}>{report.isPending ? 'Sending…' : 'Send report'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function NostrAudiobookDetail({ id }: { id: string }) {
  const valid = !!parseNostrAudiobookCatalogId(id);
  const book = useNostrAudiobook(valid ? id : undefined);
  const player = usePlayer();
  const { user } = useCurrentUser();
  const moderation = useAudiobookTakedownEditor();
  const [reportOpen, setReportOpen] = useState(false);
  const [moderationMessage, setModerationMessage] = useState<string>();
  const data = book.data;

  useSeoMeta({ title: data ? `${data.title} — Audiobooks — Ostrify` : 'Audiobook — Ostrify' });

  if (!valid) return <div className="p-6">Audiobook not found.</div>;
  if (book.isLoading) return <div className="space-y-4 p-6"><Skeleton className="h-48 w-full" /><Skeleton className="h-48 w-full" /></div>;
  if (book.isError) return (
    <div className="space-y-4 p-4 sm:p-6">
      <PageStatusBadge issues={[{ label: "This audiobook couldn't be loaded" }, ...(book.truncated ? [{ label: "Some chapters may be missing" }] : [])]} onRetry={() => book.refetch()} isRetrying={book.isFetching} />
      <p role="status" className="text-muted-foreground">Couldn’t load this audiobook right now.</p>
    </div>
  );
  if (!data) return <div className="p-6">Audiobook not found. It may have been hidden or removed.</div>;

  const isCurrent = data.chapters.some(chapter => chapter.id === player.current?.id);
  const isPlayingBook = isCurrent && player.isPlaying;
  const savedBook: SavedAudiobook = { id: data.id, source: 'nostr', catalogId: data.catalogId, title: data.title, author: data.author, covers: data.covers, language: data.language, duration: data.duration, sectionCount: data.sectionCount };
  const play = (queue: boolean) => {
    if (isPlayingBook) player.togglePlay();
    else if (queue) player.playQueue(data.chapters);
    else player.playTrack(data.chapters[0]);
  };

  const takeDown = async () => {
    setModerationMessage(undefined);
    try {
      await moderation.save(data.catalogId, 'block');
    } catch (error) {
      setModerationMessage(error instanceof Error ? error.message : 'Could not take this audiobook down.');
    }
  };

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="ostrify-detail-hero flex flex-col gap-6 rounded-2xl p-6 sm:flex-row sm:items-end">
        <AudiobookCover key={data.id} book={data} className="size-40 shrink-0 rounded-lg bg-secondary sm:size-48" />
        <div className="min-w-0">
          <p className="text-sm font-semibold uppercase tracking-wider text-brand-violet">Audiobook · Published on Nostr{data.visibility === 'hidden' ? ' · Hidden in Ostrify' : ''}</p>
          <h1 className="mt-2 text-4xl font-bold tracking-tight">{data.title}</h1>
          <p className="mt-2 text-muted-foreground">{data.author}{data.narrator ? ` · Read by ${data.narrator}` : ''}</p>
          <p className="mt-2 text-sm text-muted-foreground">
            {data.language || 'Language unspecified'} · {data.sectionCount} {data.sectionCount === 1 ? 'chapter' : 'chapters'}{data.duration ? ` · ${formatDuration(data.duration)}` : ''}{data.license ? ` · ${data.license}` : ''}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">Published by <ArtistLink pubkey={data.pubkey} className="text-foreground underline" /></p>
        </div>
      </div>

      {data.description && <p className="max-w-3xl whitespace-pre-wrap break-words text-sm text-muted-foreground">{data.description}</p>}
      {book.truncated && <PageStatusBadge issues={[{ label: "Some chapters may be missing: this publisher has too many chapters to load at once" }]} onRetry={() => book.refetch()} isRetrying={book.isFetching} />}

      <div className="flex flex-wrap items-center gap-3">
        <Button className="rounded-full" disabled={!data.chapters.length} onClick={() => play(false)}>
          {isPlayingBook ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}{isPlayingBook ? 'Pause' : 'Play first chapter'}
        </Button>
        <AudiobookActions book={savedBook} />
        {user && user.pubkey !== data.pubkey && <Button type="button" variant="ghost" size="sm" onClick={() => setReportOpen(true)}><Flag className="size-4" aria-hidden="true" /> Report</Button>}
        {user?.pubkey === data.pubkey && <Button asChild variant="outline" size="sm"><Link to="/my-audiobooks">Manage</Link></Button>}
        {moderation.canModerate && <Button type="button" variant="destructive" size="sm" disabled={moderation.saving} onClick={() => void takeDown()}><Ban className="size-4" aria-hidden="true" /> {moderation.saving ? 'Saving…' : 'Take down'}</Button>}
      </div>
      {!user && <p className="text-sm text-muted-foreground">Log in to report this audiobook.</p>}
      {moderationMessage && <p role="alert" className="text-sm text-destructive">{moderationMessage}</p>}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-bold">Chapters</h2>
          <div className="flex items-center gap-2">
            <Button type="button" className="rounded-full" disabled={!data.chapters.length} onClick={() => play(true)}>
              {isPlayingBook ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}{isPlayingBook ? 'Pause' : 'Play all chapters'}
            </Button>
            <QueueCollectionActions tracks={data.chapters} label={data.title} />
          </div>
        </div>
        <TrackList tracks={data.chapters} selectionLabel="chapters" emptyMessage="No playable chapters are available for this audiobook." />
      </section>

      <ReportDialog book={data} open={reportOpen} onOpenChange={setReportOpen} />
    </div>
  );
}
