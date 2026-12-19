import { useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { LoginArea } from '@/components/auth/LoginArea';
import { AudiobookCover } from '@/components/music/AudiobookCover';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';
import { PublishAudiobookPanel } from '@/components/music/PublishAudiobookPanel';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useMyAudiobooks } from '@/hooks/useNostrAudiobooks';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { audiobookPath } from '@/hooks/useAudiobookLibrary';
import { AUDIOBOOK_KIND, type NostrAudiobook } from '@/lib/audiobooks';
import { isAudiobookTakenDown } from '@/lib/audiobookTakedowns';
import { withMusicVisibility } from '@/lib/musicVisibility';

export default function MyAudiobooksPage() {
  useSeoMeta({ title: 'My audiobooks — Ostrify' });
  const { user } = useCurrentUser();
  const books = useMyAudiobooks();
  const publish = useNostrPublish();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<string>();
  const [pendingDelete, setPendingDelete] = useState<NostrAudiobook>();
  const [addingTo, setAddingTo] = useState<NostrAudiobook>();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();

  if (!user) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">My audiobooks</h1>
        <p className="text-sm text-muted-foreground">Log in to publish and manage audiobooks.</p>
        <LoginArea className="max-w-60" />
      </div>
    );
  }

  const run = async (book: NostrAudiobook, action: () => Promise<string>) => {
    setBusyId(book.id);
    setMessage(undefined);
    try {
      setMessage({ text: await action(), error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'The change could not be published.', error: true });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['nostr-audiobooks'] });
      setBusyId(undefined);
    }
  };

  const setVisibility = (book: NostrAudiobook, visibility: 'public' | 'hidden') => run(book, async () => {
    for (const chapter of book.chapters) {
      if (!chapter.event) throw new Error('A chapter event is unavailable. Reload and try again.');
      await publish.mutateAsync({ kind: AUDIOBOOK_KIND, content: chapter.event.content, tags: withMusicVisibility(chapter.event.tags.filter(([name]) => name !== 'client'), visibility) });
    }
    return visibility === 'hidden' ? `“${book.title}” is now hidden in Ostrify.` : `“${book.title}” is visible in Ostrify again.`;
  });

  const deleteBook = (book: NostrAudiobook) => run(book, async () => {
    const coordinates = book.chapters.flatMap(chapter => chapter.addressableId ? [['a', `${AUDIOBOOK_KIND}:${book.pubkey}:${chapter.addressableId}`]] : []);
    if (!coordinates.length) throw new Error('This book has no chapters that can be deleted.');
    await publish.mutateAsync({ kind: 5, content: 'Audiobook removed by its publisher', tags: [...coordinates, ['k', String(AUDIOBOOK_KIND)]] });
    return `A deletion request for “${book.title}” was sent to your relays.`;
  });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <Link to="/audiobooks?source=nostr" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to audiobooks
      </Link>
      <div>
        <h1 className="text-3xl font-bold">My audiobooks</h1>
        <p className="mt-2 text-sm text-muted-foreground">Publish a book chapter by chapter, then hide or remove it here.</p>
      </div>

      <PublishAudiobookPanel targetBook={addingTo ? (books.data?.find(book => book.catalogId === addingTo.catalogId) ?? addingTo) : undefined} onCancelAppend={() => setAddingTo(undefined)} />

      <Card>
        <CardHeader>
          <CardTitle>Published books</CardTitle>
          <CardDescription>
            Hiding removes a book from Ostrify only. Deleting asks relays to drop it; relays that ignore deletion requests may keep a copy, and the audio files stay on the media server.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <PageStatusBadge issues={[...(books.isError ? [{ label: 'Your audiobooks could not be loaded from relays' }] : []), ...(books.truncated ? [{ label: 'Some of your audiobooks may be missing: too many chapters to load at once' }] : [])]} onRetry={() => void books.refetch()} isRetrying={books.isFetching} />
          {message && <p role={message.error ? 'alert' : 'status'} className={`text-sm ${message.error ? 'text-destructive' : 'text-muted-foreground'}`}>{message.text}</p>}
          {books.isLoading ? (
            <div className="space-y-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
          ) : !books.data?.length ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">You haven’t published any audiobooks yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {books.data.map(book => {
                const busy = busyId === book.id;
                return (
                  <li key={book.id} className="flex flex-wrap items-center gap-3 py-3">
                    <Link to={audiobookPath(book)} className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline-2 focus-visible:outline-primary">
                      <AudiobookCover book={book} className="size-14 shrink-0 rounded-md bg-secondary" />
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{book.title}</p>
                        <p className="truncate text-sm text-muted-foreground">{book.author} · {book.sectionCount} {book.sectionCount === 1 ? 'chapter' : 'chapters'}{book.visibility === 'hidden' ? ' · Hidden in Ostrify' : ''}</p>
                        {isAudiobookTakenDown(book.catalogId) && <p className="text-sm text-destructive">Removed from Ostrify by the moderators.</p>}
                      </div>
                    </Link>
                    <Button type="button" variant="outline" size="sm" disabled={!!busyId} onClick={() => void setVisibility(book, book.visibility === 'hidden' ? 'public' : 'hidden')}>
                      {book.visibility === 'hidden' ? <Eye className="size-4" aria-hidden="true" /> : <EyeOff className="size-4" aria-hidden="true" />}
                      {busy ? 'Saving…' : book.visibility === 'hidden' ? 'Show' : 'Hide'}
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={!!busyId} onClick={() => { setAddingTo(book); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                      <Plus className="size-4" aria-hidden="true" /> Add chapters
                    </Button>
                    <Button type="button" variant="destructive" size="sm" disabled={!!busyId} onClick={() => setPendingDelete(book)}>
                      <Trash2 className="size-4" aria-hidden="true" /> Delete
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!pendingDelete} onOpenChange={open => { if (!open) setPendingDelete(undefined); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{pendingDelete?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This sends a deletion request for all {pendingDelete?.sectionCount} chapters to your relays. It can’t be undone, and relays that ignore deletion requests may keep a copy.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const book = pendingDelete; setPendingDelete(undefined); if (book) void deleteBook(book); }}>Delete book</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
