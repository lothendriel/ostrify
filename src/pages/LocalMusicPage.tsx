import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSeoMeta } from "@unhead/react";
import { FolderOpen, HardDrive, Play, Search, ShieldCheck, Shuffle, Trash2, Upload, X } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { TrackList } from "@/components/music/TrackList";
import { QueueCollectionActions } from "@/components/music/QueueCollectionActions";
import { useLocalMusicLibrary } from "@/hooks/useLocalMusic";
import { usePlayer } from "@/hooks/usePlayer";
import { useToast } from "@/hooks/useToast";
import {
  addLocalAudioFiles,
  clearLocalLibrary,
  getLocalStorageEstimate,
  isSupportedLocalAudioFile,
  localRecordToTrack,
  removeLocalTrack,
  requestPersistentLocalStorage,
  type LocalStorageEstimate,
} from "@/lib/localMusic";
import { localTrackId, type Track } from "@/lib/music";

interface ImportStatus {
  done: number;
  total: number;
  current: string;
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "Unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export default function LocalMusicPage() {
  useSeoMeta({ title: "Local Files — Ostrify" });
  const player = usePlayer();
  const { toast } = useToast();
  const { tracks, loading, loaded, error } = useLocalMusicLibrary();
  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState<ImportStatus>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [estimate, setEstimate] = useState<LocalStorageEstimate>({});
  const [clearOpen, setClearOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestingPersist, setRequestingPersist] = useState(false);

  // React does not know the non-standard directory attribute; set it for folder import.
  useEffect(() => {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("directory", "");
  }, []);

  const refreshEstimate = useCallback(async () => {
    setEstimate(await getLocalStorageEstimate());
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getLocalStorageEstimate().then(result => {
      if (!cancelled) setEstimate(result);
    });
    return () => { cancelled = true; };
  }, [tracks.length]);

  const libraryTracks = useMemo(() => tracks.map(localRecordToTrack), [tracks]);
  const fileNameById = useMemo(() => new Map(tracks.map(track => [track.id, track.fileName])), [tracks]);
  const totalBytes = useMemo(() => tracks.reduce((sum, track) => sum + track.size, 0), [tracks]);
  const visibleTracks = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return libraryTracks;
    return libraryTracks.filter(track =>
      [track.title, track.artist, track.album, track.localId ? fileNameById.get(track.localId) : undefined]
        .filter((value): value is string => typeof value === "string")
        .some(value => value.toLocaleLowerCase().includes(needle)),
    );
  }, [fileNameById, libraryTracks, query]);

  const importFiles = async (files: File[]) => {
    const audioFiles = files.filter(isSupportedLocalAudioFile);
    if (audioFiles.length === 0) {
      setMessage({ text: "No supported audio files were selected. Choose MP3, M4A/AAC, FLAC, OGG/Opus, WAV, or WebM audio.", error: true });
      return;
    }
    setMessage(undefined);
    setImporting({ done: 0, total: audioFiles.length, current: audioFiles[0].name });
    try {
      const result = await addLocalAudioFiles(audioFiles, {
        onProgress: (done, total, current) => setImporting({ done, total, current }),
      });
      const parts: string[] = [];
      if (result.added.length) parts.push(`Added ${result.added.length} ${result.added.length === 1 ? "track" : "tracks"}.`);
      if (result.skipped) parts.push(`${result.skipped} already in your library.`);
      if (result.failed.length) parts.push(`${result.failed.length} could not be saved: ${result.failed[0].name} — ${result.failed[0].reason}`);
      if (parts.length === 0) parts.push("No new tracks were added.");
      const failedOnly = result.added.length === 0 && result.failed.length > 0;
      setMessage({ text: parts.join(" "), error: failedOnly });
      if (result.added.length > 0 || result.failed.length > 0) {
        toast({
          title: result.added.length ? `Added ${result.added.length} ${result.added.length === 1 ? "track" : "tracks"}` : "Local import failed",
          description: result.failed.length ? result.failed[0].reason : result.skipped ? `${result.skipped} duplicate ${result.skipped === 1 ? "file was" : "files were"} skipped.` : undefined,
          variant: failedOnly ? "destructive" : undefined,
        });
      }
      await refreshEstimate();
    } catch (importError) {
      const text = importError instanceof Error ? importError.message : "Could not import these files.";
      setMessage({ text, error: true });
      toast({ title: "Could not import local music", description: text, variant: "destructive" });
    } finally {
      setImporting(undefined);
    }
  };

  const onInputChange = (input: HTMLInputElement | null) => {
    const files = input?.files ? Array.from(input.files) : [];
    if (input) input.value = "";
    if (files.length) void importFiles(files);
  };

  const playAll = () => {
    if (visibleTracks.length) player.playQueue(visibleTracks);
  };

  const shuffleAll = () => {
    if (visibleTracks.length === 0) return;
    const shuffled = [...visibleTracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    player.playQueue(shuffled);
  };

  const removeTrack = async (track: Track) => {
    const id = localTrackId(track);
    if (!id) return;
    try {
      await removeLocalTrack(id);
      toast({ title: "Removed from local files", description: track.title });
      await refreshEstimate();
    } catch (removeError) {
      toast({ title: "Could not remove track", description: removeError instanceof Error ? removeError.message : undefined, variant: "destructive" });
    }
  };

  const clearLibrary = async () => {
    setBusy(true);
    try {
      await clearLocalLibrary();
      setClearOpen(false);
      toast({ title: "Local library cleared", description: "Imported copies were removed from this browser." });
      await refreshEstimate();
    } catch (clearError) {
      toast({ title: "Could not clear local library", description: clearError instanceof Error ? clearError.message : undefined, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const protectStorage = async () => {
    setRequestingPersist(true);
    try {
      const persisted = await requestPersistentLocalStorage();
      await refreshEstimate();
      toast({
        title: persisted ? "Browser storage is protected" : "Storage protection was not granted",
        description: persisted
          ? "The browser will avoid automatically clearing Ostrify's local files when disk space runs low."
          : "Your files still work, but the browser may remove them if storage gets tight or you clear site data.",
      });
    } finally {
      setRequestingPersist(false);
    }
  };

  const usagePercent = estimate.quota && estimate.quota > 0 ? Math.min(100, ((estimate.usage ?? 0) / estimate.quota) * 100) : undefined;
  const importPercent = importing && importing.total > 0 ? (importing.done / importing.total) * 100 : 0;

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <header className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-violet-900/75 via-slate-950 to-card p-6 sm:p-8">
        <div className="pointer-events-none absolute -right-8 -top-10 size-48 rounded-full bg-primary/20 blur-3xl" aria-hidden="true" />
        <div className="relative">
          <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-violet-200"><HardDrive className="size-4" aria-hidden="true" /> On this device</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Local Files</h1>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            Play music stored on this device through Ostrify. Imported files stay in this browser and are never uploaded to Blossom or sent to Nostr relays.
          </p>
        </div>
      </header>

      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2"><Upload className="size-5 text-primary" aria-hidden="true" /> Add music</CardTitle>
            <CardDescription>Pick individual audio files or a music folder. Titles, artists, albums, duration, and embedded cover art are read on this device.</CardDescription>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button type="button" onClick={() => filesInputRef.current?.click()} disabled={!!importing}>
              <Upload className="size-4" /> Add files
            </Button>
            <Button type="button" variant="outline" onClick={() => folderInputRef.current?.click()} disabled={!!importing}>
              <FolderOpen className="size-4" /> Add folder
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <input
            ref={filesInputRef}
            type="file"
            multiple
            accept="audio/*,.mp3,.mpga,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac,.weba,.webm"
            className="hidden"
            aria-label="Choose local audio files"
            onChange={event => onInputChange(event.currentTarget)}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            accept="audio/*,.mp3,.mpga,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac,.weba,.webm"
            className="hidden"
            aria-label="Choose a folder of local audio files"
            onChange={event => onInputChange(event.currentTarget)}
          />
          {importing && <div className="space-y-2" role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-medium">Adding {importing.current}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{importing.done} of {importing.total}</span>
            </div>
            <Progress value={importPercent} aria-label="Import progress" />
          </div>}
          {message && <Alert variant={message.error ? "destructive" : "default"}>
            {message.error ? <X className="size-4" /> : <ShieldCheck className="size-4" />}
            <AlertTitle>{message.error ? "Import problem" : "Local library updated"}</AlertTitle>
            <AlertDescription>{message.text}</AlertDescription>
          </Alert>}
          <p className="text-xs text-muted-foreground">
            Files are copied into this browser’s storage so they survive reloads. Clearing site data in your browser removes them; your original files are never changed. Folder selection works in desktop browsers; on phones, add files individually.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary" aria-hidden="true" /> This browser’s storage</CardTitle>
          <CardDescription>Local files are private to this browser. They are not synced to other devices, shared in party rooms, or published as listening statuses.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border/70 bg-secondary/30 p-3">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Imported tracks</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{tracks.length}</p>
            </div>
            <div className="rounded-lg border border-border/70 bg-secondary/30 p-3">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Local music size</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{formatBytes(totalBytes)}</p>
            </div>
            <div className="rounded-lg border border-border/70 bg-secondary/30 p-3">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Browser storage used</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{formatBytes(estimate.usage)}{estimate.quota ? <span className="text-sm font-normal text-muted-foreground"> / {formatBytes(estimate.quota)}</span> : null}</p>
            </div>
          </div>
          {usagePercent !== undefined && <div className="space-y-1.5">
            <Progress value={usagePercent} aria-label="Browser storage usage" />
            <p className="text-xs text-muted-foreground">Browser storage used by Ostrify, including cached pages and other local data.</p>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {estimate.persisted === true
                ? "This browser has marked Ostrify’s storage as persistent."
                : "Ask this browser to keep Ostrify’s storage when disk space runs low."}
            </p>
            {estimate.persisted !== true && <Button type="button" variant="outline" size="sm" onClick={() => void protectStorage()} disabled={requestingPersist}>
              <ShieldCheck className="size-4" /> {requestingPersist ? "Requesting…" : "Protect storage"}
            </Button>}
          </div>
        </CardContent>
      </Card>

      <section aria-labelledby="local-library-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="local-library-heading" className="text-2xl font-bold tracking-tight">Your local music</h2>
            <p className="text-sm text-muted-foreground">{tracks.length ? `${tracks.length} ${tracks.length === 1 ? "track" : "tracks"} on this device` : "Nothing imported yet"}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Filter local files" aria-label="Filter local files" className="h-9 w-52 pl-9" />
            </div>
            <Button type="button" onClick={playAll} disabled={visibleTracks.length === 0 || !!importing}><Play className="size-4 fill-current" /> Play all</Button>
            <QueueCollectionActions tracks={visibleTracks} label="Local music" />
            <Button type="button" variant="outline" onClick={shuffleAll} disabled={visibleTracks.length === 0 || !!importing}><Shuffle className="size-4" /> Shuffle</Button>
            <Button type="button" variant="outline" onClick={() => setClearOpen(true)} disabled={tracks.length === 0 || busy || !!importing} className="text-destructive hover:text-destructive">
              <Trash2 className="size-4" /> Clear
            </Button>
          </div>
        </div>

        {error && <Alert variant="destructive">
          <X className="size-4" />
          <AlertTitle>Local music storage is unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>}

        {loading || !loaded ? <div className="space-y-2" aria-label="Loading local files">
          {Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-3 rounded-lg border border-border/60 p-3">
            <Skeleton className="size-10 rounded-md" />
            <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-1/4" /></div>
          </div>)}
        </div> : visibleTracks.length > 0 ? <TrackList
          tracks={visibleTracks}
          onRemove={track => void removeTrack(track)}
          removeLabel="Remove from local files"
          selectionLabel="local tracks"
          emptyMessage="No local files match your filter."
        /> : tracks.length > 0 ? <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="mx-auto max-w-sm text-muted-foreground">No local files match “{query}”.</p>
        </div> : <div className="rounded-xl border border-dashed border-border/80 bg-card/40 px-6 py-12 text-center">
          <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary"><HardDrive className="size-7" aria-hidden="true" /></div>
          <h3 className="text-lg font-semibold">Your local library is empty</h3>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">Add songs from this device to play them with Ostrify’s queue, shuffle, repeat, and listening room — without uploading anything.</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button type="button" onClick={() => filesInputRef.current?.click()} disabled={!!importing}><Upload className="size-4" /> Add files</Button>
            <Button type="button" variant="outline" onClick={() => folderInputRef.current?.click()} disabled={!!importing}><FolderOpen className="size-4" /> Add folder</Button>
          </div>
        </div>}
      </section>

      <AlertDialog open={clearOpen} onOpenChange={value => { if (!busy) setClearOpen(value); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear all local files?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes {tracks.length} imported {tracks.length === 1 ? "track" : "tracks"} and their embedded artwork from this browser. Your original audio files stay on this device.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={event => { event.preventDefault(); void clearLibrary(); }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {busy ? "Clearing…" : "Clear local library"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
