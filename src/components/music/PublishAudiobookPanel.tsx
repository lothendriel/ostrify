import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, LoaderCircle, TriangleAlert, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useUploadFile } from '@/hooks/useUploadFile';
import { useMyAudiobooks } from '@/hooks/useNostrAudiobooks';
import { withMusicVisibility } from '@/lib/musicVisibility';
import { sanitizeUrl } from '@/lib/sanitize';
import {
  AUDIOBOOK_CHAPTER_MAX_BYTES,
  AUDIOBOOK_KIND,
  AUDIOBOOK_LICENSES,
  AUDIOBOOK_MAX_CHAPTERS,
  buildAudiobookChapterTags,
  checkChapterSize,
  type NostrAudiobook,
} from '@/lib/audiobooks';

const DESCRIPTION_LIMIT = 2000;
const MIB = 1024 * 1024;

interface ChapterDraft {
  id: string;
  file: File;
  title: string;
}

function uploadUrl(tags: string[][]): string | undefined {
  return sanitizeUrl(tags.find(([name]) => name === 'url')?.[1]);
}

/** Read the length of a local audio file in seconds. Resolves undefined when the browser can't decode it. */
function readDuration(file: File): Promise<number | undefined> {
  return new Promise(resolve => {
    const audio = new Audio();
    const objectUrl = URL.createObjectURL(file);
    const finish = (duration: number | undefined) => {
      URL.revokeObjectURL(objectUrl);
      resolve(duration);
    };
    const timer = setTimeout(() => finish(undefined), 10_000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      finish(undefined);
    };
    audio.src = objectUrl;
  });
}

function chapterTitleFromFile(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
}

export function PublishAudiobookPanel({ targetBook, onCancelAppend }: { targetBook?: NostrAudiobook; onCancelAppend?: () => void }) {
  const publish = useNostrPublish();
  const upload = useUploadFile();
  const queryClient = useQueryClient();
  const myBooks = useMyAudiobooks();
  const [selectedBookId, setSelectedBookId] = useState<string>('');

  // In append mode the book is fixed; in publish mode the user can pick an existing book or start fresh.
  const existingBook = targetBook ?? myBooks.data?.find(book => book.bookId === selectedBookId);
  const isAppend = !!existingBook;

  const [bookId, setBookId] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [narrator, setNarrator] = useState('');
  const [language, setLanguage] = useState('');
  const [genres, setGenres] = useState('');
  const [license, setLicense] = useState('');
  const [description, setDescription] = useState('');
  const [cover, setCover] = useState<File | undefined>();
  const [chapters, setChapters] = useState<ChapterDraft[]>([]);
  const [hidden, setHidden] = useState(false);
  const [attested, setAttested] = useState(false);
  const [progress, setProgress] = useState<string>();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  // Finished uploads, kept so a retry doesn't send the same large file again.
  const uploaded = useRef(new Map<string, string[][]>());
  const busy = !!progress;
  // Next chapter number: highest existing track number + 1, or 1 for a new book.
  // Using sectionCount alone can collide when a previous publish left numbering gaps.
  const nextTrackNumber = existingBook?.chapters.reduce((max, ch) => Math.max(max, ch.trackNumber ?? 0), 0) ?? 0;

  // When a book is selected for append, pre-fill metadata from its newest chapter.
  const selectBook = (bookId: string) => {
    setSelectedBookId(bookId);
    const book = myBooks.data?.find(b => b.bookId === bookId);
    if (!book) return;
    setTitle(book.title);
    setAuthor(book.author);
    setNarrator(book.narrator ?? '');
    setLanguage(book.language ?? '');
    setGenres(''); // genres aren't stored per-book in a recoverable way
    setLicense(book.license ?? '');
    setDescription(book.description ?? '');
    setHidden(book.visibility === 'hidden');
    setAttested(false); // require re-attestation for new chapters
    setChapters([]);
    uploaded.current.clear();
    setMessage(undefined);
  };

  const resetForm = () => {
    setSelectedBookId('');
    setBookId(crypto.randomUUID());
    setTitle(''); setAuthor(''); setNarrator(''); setLanguage(''); setGenres(''); setLicense(''); setDescription('');
    setCover(undefined); setChapters([]); setHidden(false); setAttested(false);
    uploaded.current.clear();
    setMessage(undefined);
  };

  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const skipped: string[] = [];
    const accepted: ChapterDraft[] = [];
    const chapterCount = existingBook?.sectionCount ?? 0;
    for (const file of Array.from(files).sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }))) {
      if (!file.type.startsWith('audio/')) skipped.push(`${file.name} is not an audio file`);
      else if (file.size > AUDIOBOOK_CHAPTER_MAX_BYTES) skipped.push(`${file.name}: ${checkChapterSize(file.size).message}`);
      else accepted.push({ id: crypto.randomUUID(), file, title: chapterTitleFromFile(file.name) });
    }
    const room = AUDIOBOOK_MAX_CHAPTERS - chapterCount - chapters.length;
    if (accepted.length > room) skipped.push(`A book can have at most ${AUDIOBOOK_MAX_CHAPTERS} chapters`);
    setChapters(current => [...current, ...accepted.slice(0, Math.max(0, room))]);
    setMessage(skipped.length ? { text: `Some files were skipped. ${skipped.join('; ')}`, error: true } : undefined);
  };

  const moveChapter = (index: number, direction: -1 | 1) => setChapters(current => {
    const destination = index + direction;
    if (destination < 0 || destination >= current.length) return current;
    const next = [...current];
    [next[index], next[destination]] = [next[destination], next[index]];
    return next;
  });

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(undefined);
    if (!attested) { setMessage({ text: 'Confirm that you have the rights to publish this audiobook.', error: true }); return; }
    if (!title.trim() || !author.trim()) { setMessage({ text: 'Enter the book title and author.', error: true }); return; }
    if (!chapters.length) { setMessage({ text: 'Add at least one chapter.', error: true }); return; }
    if (chapters.some(chapter => !chapter.title.trim())) { setMessage({ text: 'Every chapter needs a title.', error: true }); return; }
    if (description.length > DESCRIPTION_LIMIT) { setMessage({ text: 'The description is too long.', error: true }); return; }

    try {
      let coverUrl: string | undefined;
      if (cover) {
        setProgress('Uploading cover…');
        coverUrl = uploadUrl(await upload.mutateAsync(cover));
        if (!coverUrl) throw new Error('The cover upload did not return a usable URL.');
      }

      const firstTrackNumber = nextTrackNumber;
      let published = 0;
      const failures: string[] = [];
      for (const [index, chapter] of chapters.entries()) {
        setProgress(`Uploading chapter ${firstTrackNumber + index + 1}…`);
        try {
          const duration = await readDuration(chapter.file);
          const mediaTags = uploaded.current.get(chapter.id) ?? await upload.mutateAsync(chapter.file);
          uploaded.current.set(chapter.id, mediaTags);
          const url = uploadUrl(mediaTags);
          if (!url) throw new Error('The upload did not return a usable audio URL.');
          const tags = buildAudiobookChapterTags({
            chapterId: chapter.id,
            url,
            chapterTitle: chapter.title,
            // Chapter numbers continue from the highest existing track number in append mode.
            trackNumber: firstTrackNumber + index + 1,
            book: { id: isAppend ? existingBook!.bookId : bookId, title, author, narrator, language, license, genres: genres.split(','), cover: coverUrl },
            rightsAttested: attested,
            mime: chapter.file.type,
            duration,
            mediaTags,
          });
          await publish.mutateAsync({ kind: AUDIOBOOK_KIND, content: description.trim(), tags: withMusicVisibility(tags, hidden ? 'hidden' : 'public') });
          published += 1;
        } catch (error) {
          failures.push(`${chapter.title}: ${error instanceof Error ? error.message : 'publish failed'}`);
        }
      }
      await queryClient.invalidateQueries({ queryKey: ['nostr-audiobooks'] });

      if (failures.length) {
        // Keep the whole list so chapter numbers stay the same on retry. Published chapters are replaced, not duplicated,
        // and files that already uploaded are not sent again.
        setMessage({ text: `${published} of ${chapters.length} chapters published. Press Publish again to retry the rest: ${failures.join('; ')}`, error: true });
      } else {
        setMessage({ text: isAppend ? `Added ${published} chapter${published === 1 ? '' : 's'} to “${title.trim()}”.` : `“${title.trim()}” was published with ${published} chapter${published === 1 ? '' : 's'}${hidden ? ' and is hidden in Ostrify' : ''}.`, error: false });
        if (!isAppend) resetForm();
        else { setChapters([]); setAttested(false); uploaded.current.clear(); }
      }
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Could not publish this audiobook.', error: true });
    } finally {
      setProgress(undefined);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{isAppend ? `Add chapters to “${existingBook!.title}”` : 'Publish an audiobook'}</CardTitle>
        <CardDescription>
          {isAppend
            ? `Each chapter is uploaded to your Blossom server and published to your write relays. Audio only; up to ${AUDIOBOOK_CHAPTER_MAX_BYTES / MIB} MB per chapter.`
            : `Each chapter is uploaded to your Blossom server and published to your write relays. Audio only; up to ${AUDIOBOOK_CHAPTER_MAX_BYTES / MIB} MB per chapter.`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-6">
          {/* Book selector: only in publish mode, and only when the user has existing books */}
          {!targetBook && myBooks.data && myBooks.data.length > 0 && (
            <div className="space-y-2">
              <Label htmlFor="audiobook-target">Add to existing book <span className="text-muted-foreground">(optional)</span></Label>
              <select
                id="audiobook-target"
                value={selectedBookId}
                onChange={event => selectBook(event.target.value)}
                disabled={busy}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              >
                <option value="">Publish a new book</option>
                {myBooks.data.map(book => (
                  <option key={book.bookId} value={book.bookId}>
                    {book.title} ({book.sectionCount} {book.sectionCount === 1 ? 'chapter' : 'chapters'})
                  </option>
                ))}
              </select>
              {isAppend && (
                <p className="text-sm text-muted-foreground">
                  New chapters will continue from chapter {nextTrackNumber + 1}. Book metadata is pre-filled; changes apply to the whole book.
                </p>
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="audiobook-title">Book title</Label><Input id="audiobook-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200} required disabled={busy} /></div>
            <div className="space-y-2"><Label htmlFor="audiobook-author">Author</Label><Input id="audiobook-author" value={author} onChange={event => setAuthor(event.target.value)} maxLength={200} required disabled={busy} /></div>
            <div className="space-y-2"><Label htmlFor="audiobook-narrator">Narrator <span className="text-muted-foreground">(optional)</span></Label><Input id="audiobook-narrator" value={narrator} onChange={event => setNarrator(event.target.value)} maxLength={200} disabled={busy} /></div>
            <div className="space-y-2"><Label htmlFor="audiobook-language">Language <span className="text-muted-foreground">(optional)</span></Label><Input id="audiobook-language" value={language} onChange={event => setLanguage(event.target.value)} maxLength={40} placeholder="English" disabled={busy} /></div>
            <div className="space-y-2"><Label htmlFor="audiobook-genres">Genres <span className="text-muted-foreground">(optional, comma-separated)</span></Label><Input id="audiobook-genres" value={genres} onChange={event => setGenres(event.target.value)} maxLength={80} placeholder="fiction, mystery" disabled={busy} /></div>
            <div className="space-y-2">
              <Label htmlFor="audiobook-license">License <span className="text-muted-foreground">(optional)</span></Label>
              <select id="audiobook-license" value={license} onChange={event => setLicense(event.target.value)} disabled={busy} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">
                <option value="">Not specified</option>
                {AUDIOBOOK_LICENSES.map(option => <option key={option} value={option}>{option}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="audiobook-description">Description <span className="text-muted-foreground">(optional)</span></Label>
            <Textarea id="audiobook-description" value={description} onChange={event => setDescription(event.target.value)} maxLength={DESCRIPTION_LIMIT} rows={3} disabled={busy} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="audiobook-cover">Cover image <span className="text-muted-foreground">(optional)</span></Label>
            <Input id="audiobook-cover" type="file" accept="image/*" disabled={busy} onChange={event => setCover(event.target.files?.[0])} />
          </div>

          <div className="space-y-3">
            <Label htmlFor="audiobook-chapters">{isAppend ? 'New chapters' : 'Chapters'}</Label>
            <Input id="audiobook-chapters" type="file" accept="audio/*" multiple disabled={busy} onChange={event => { addFiles(event.target.files); event.target.value = ''; }} />
            <p className="text-sm text-muted-foreground">
              {isAppend
                ? `Choose one audio file per new chapter. They will be numbered starting at ${nextTrackNumber + 1}.`
                : 'Choose one audio file per chapter. Files are sorted by name; use the arrows to change the order.'}
            </p>
            {chapters.length > 0 && (
              <ol className="divide-y divide-border rounded-md border">
                {chapters.map((chapter, index) => {
                  const size = checkChapterSize(chapter.file.size);
                  const chapterNumber = nextTrackNumber + index + 1;
                  return (
                    <li key={chapter.id} className="flex flex-wrap items-center gap-2 p-3">
                      <span className="w-7 shrink-0 text-right text-sm tabular-nums text-muted-foreground">{chapterNumber}</span>
                      <div className="min-w-40 flex-1 space-y-1">
                        <Input value={chapter.title} aria-label={`Title of chapter ${chapterNumber}`} maxLength={200} disabled={busy} onChange={event => setChapters(current => current.map(item => item.id === chapter.id ? { ...item, title: event.target.value } : item))} />
                        <p className="truncate text-xs text-muted-foreground">{chapter.file.name} · {Math.max(1, Math.round(chapter.file.size / MIB))} MB</p>
                        {size.level === 'warn' && <p className="flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400"><TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />{size.message}</p>}
                      </div>
                      <Button type="button" variant="ghost" size="icon" aria-label={`Move chapter ${chapterNumber} up`} disabled={busy || index === 0} onClick={() => moveChapter(index, -1)}><ArrowUp className="size-4" /></Button>
                      <Button type="button" variant="ghost" size="icon" aria-label={`Move chapter ${chapterNumber} down`} disabled={busy || index === chapters.length - 1} onClick={() => moveChapter(index, 1)}><ArrowDown className="size-4" /></Button>
                      <Button type="button" variant="ghost" size="icon" aria-label={`Remove chapter ${chapterNumber}`} disabled={busy} onClick={() => setChapters(current => current.filter(item => item.id !== chapter.id))}><X className="size-4" /></Button>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <div className="flex items-start gap-3">
            <Checkbox id="audiobook-hidden" checked={hidden} disabled={busy} onCheckedChange={checked => setHidden(checked === true)} className="mt-0.5" />
            <Label htmlFor="audiobook-hidden" className="font-normal leading-5">
              {isAppend ? 'Hide new chapters in Ostrify.' : 'Hide this book in Ostrify for now. It is still public on Nostr relays and on the media server.'}
            </Label>
          </div>

          <div className="flex items-start gap-3 rounded-md border border-border p-4">
            <Checkbox id="audiobook-rights" checked={attested} disabled={busy} onCheckedChange={checked => setAttested(checked === true)} className="mt-0.5" />
            <Label htmlFor="audiobook-rights" className="font-normal leading-5">
              I confirm that I own this recording or am licensed to distribute it, and that I hold the rights to the underlying work (or it is in the public domain).
              I understand that publishing copyrighted material without rights can expose me to legal liability, that Ostrify does not review uploads, and that moderators can remove the book if it is reported. <span className="text-destructive">(required)</span>
            </Label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" className="publish-cta" disabled={busy || !attested || !chapters.length}>
              {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Upload className="size-4" aria-hidden="true" />}
              {busy ? 'Publishing…' : isAppend ? 'Add chapters' : 'Publish audiobook'}
            </Button>
            {isAppend && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => { resetForm(); onCancelAppend?.(); }}>
                Cancel
              </Button>
            )}
            {progress && <p role="status" className="text-sm text-muted-foreground">{progress} Keep this tab open.</p>}
          </div>

          {message && (
            <p role={message.error ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${message.error ? 'border-destructive/50 text-destructive' : 'border-primary/30 bg-primary/5 text-foreground'}`}>
              {message.error ? <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
              {message.text}
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
