import { AUDIO_EXT_RE, LOCAL_TRACK_URL_PREFIX, type Track } from "@/lib/music";
import { metadataFromFileName, readLocalAudioTags } from "@/lib/localMusicMetadata";

/**
 * Browser-local music library backed by IndexedDB.
 *
 * Audio is stored only in this origin's database and never uploaded. Metadata and audio live
 * in separate stores so listing the library does not pull every recording into memory. The
 * Track URL is a stable `local:<id>` marker; a session-scoped `blob:` URL is created only when
 * playback or artwork needs it.
 */

export interface LocalTrackRecord {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  trackNumber?: number;
  duration?: number;
  mimeType?: string;
  fileName: string;
  size: number;
  fingerprint: string;
  hasArtwork: boolean;
  addedAt: number;
}

interface LocalTrackBlobRecord {
  id: string;
  audio: Blob;
  artwork?: Blob;
}

interface LocalTrackInput {
  record: LocalTrackRecord;
  audio: Blob;
  artwork?: Blob;
}

const DATABASE_NAME = "ostrify-local-music";
const DATABASE_VERSION = 1;
const TRACKS_STORE = "tracks";
const BLOBS_STORE = "blobs";
const DURATION_PROBE_TIMEOUT_MS = 10_000;

export interface AddLocalFilesResult {
  added: LocalTrackRecord[];
  skipped: number;
  failed: Array<{ name: string; reason: string }>;
}

export interface LocalLibrarySnapshot {
  tracks: LocalTrackRecord[];
  loading: boolean;
  loaded: boolean;
  error?: string;
}

let snapshot: LocalLibrarySnapshot = { tracks: [], loading: false, loaded: false };
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | undefined;

function emit(): void {
  for (const listener of listeners) listener();
}

function setSnapshot(update: LocalLibrarySnapshot | ((previous: LocalLibrarySnapshot) => LocalLibrarySnapshot)): void {
  snapshot = typeof update === "function" ? update(snapshot) : update;
  emit();
}

export function getLocalLibrarySnapshot(): LocalLibrarySnapshot {
  return snapshot;
}

export function subscribeLocalLibrary(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("This browser does not support local music storage."));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TRACKS_STORE)) db.createObjectStore(TRACKS_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(BLOBS_STORE)) db.createObjectStore(BLOBS_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open the local music library."));
    request.onblocked = () => reject(new Error("The local music library is open in another tab. Close other Ostrify tabs and try again."));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Local music storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Local music storage was interrupted."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Local music storage failed."));
  });
}

function friendlyStorageError(error: unknown): Error {
  if (error instanceof DOMException && error.name === "QuotaExceededError") {
    return new Error("Not enough browser storage is available for this file. Remove some local music or free up disk space, then try again.");
  }
  if (error instanceof Error) return error;
  return new Error("Could not save this file to browser storage.");
}

async function listTracksFromDatabase(): Promise<LocalTrackRecord[]> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(TRACKS_STORE, "readonly");
    const done = transactionDone(transaction);
    const tracks = await requestResult(transaction.objectStore(TRACKS_STORE).getAll() as IDBRequest<LocalTrackRecord[]>);
    await done;
    return tracks.sort((a, b) => b.addedAt - a.addedAt);
  } finally {
    db.close();
  }
}

export async function ensureLocalLibraryLoaded(): Promise<void> {
  if (snapshot.loaded) return;
  if (loadPromise) return loadPromise;
  setSnapshot({ ...snapshot, loading: true, error: undefined });
  loadPromise = listTracksFromDatabase()
    .then(tracks => {
      setSnapshot(previous => {
        // An import might have finished while this initial read was in flight; keep its tracks too.
        const byId = new Map(tracks.map(track => [track.id, track]));
        for (const track of previous.tracks) if (!byId.has(track.id)) byId.set(track.id, track);
        return { tracks: [...byId.values()].sort((a, b) => b.addedAt - a.addedAt), loading: false, loaded: true };
      });
    })
    .catch((error: unknown) => {
      setSnapshot({ ...snapshot, loading: false, loaded: true, error: friendlyStorageError(error).message });
    })
    .finally(() => {
      loadPromise = undefined;
    });
  return loadPromise;
}

export async function refreshLocalLibrary(): Promise<void> {
  const tracks = await listTracksFromDatabase();
  setSnapshot({ tracks, loading: false, loaded: true, error: undefined });
}

async function saveTrack(input: LocalTrackInput): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction([TRACKS_STORE, BLOBS_STORE], "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(TRACKS_STORE).put(input.record);
    const blobRecord: LocalTrackBlobRecord = { id: input.record.id, audio: input.audio, ...(input.artwork ? { artwork: input.artwork } : {}) };
    transaction.objectStore(BLOBS_STORE).put(blobRecord);
    await done;
  } finally {
    db.close();
  }
}

export async function removeLocalTrack(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction([TRACKS_STORE, BLOBS_STORE], "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(TRACKS_STORE).delete(id);
    transaction.objectStore(BLOBS_STORE).delete(id);
    await done;
    revokeLocalAudioUrl(id);
    revokeLocalArtworkUrl(id);
    setSnapshot({ ...snapshot, tracks: snapshot.tracks.filter(track => track.id !== id) });
  } finally {
    db.close();
  }
}

export async function clearLocalLibrary(): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction([TRACKS_STORE, BLOBS_STORE], "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(TRACKS_STORE).clear();
    transaction.objectStore(BLOBS_STORE).clear();
    await done;
    revokeAllLocalUrls();
    setSnapshot({ ...snapshot, tracks: [], loaded: true, error: undefined });
  } finally {
    db.close();
  }
}

async function getBlobRecord(id: string): Promise<LocalTrackBlobRecord | undefined> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BLOBS_STORE, "readonly");
    const done = transactionDone(transaction);
    const record = await requestResult(transaction.objectStore(BLOBS_STORE).get(id) as IDBRequest<LocalTrackBlobRecord | undefined>);
    await done;
    return record;
  } finally {
    db.close();
  }
}

/** Whether a File can be imported as local music. */
export function isSupportedLocalAudioFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.startsWith("audio/") || AUDIO_EXT_RE.test(file.name);
}

export function localAudioFingerprint(file: Pick<File, "name" | "size" | "lastModified"> & { webkitRelativePath?: string }): string {
  return `${file.webkitRelativePath || file.name}\u0000${file.size}\u0000${file.lastModified}`;
}

function newLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function probeAudioDuration(blob: Blob): Promise<number | undefined> {
  if (typeof Audio === "undefined" || typeof URL === "undefined") return Promise.resolve(undefined);
  return new Promise(resolve => {
    const objectUrl = URL.createObjectURL(blob);
    const audio = new Audio();
    let settled = false;
    const finish = (duration?: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeEventListener("loadedmetadata", onMetadata);
      audio.removeEventListener("error", onError);
      audio.removeAttribute("src");
      try { audio.load(); } catch { /* Nothing to release. */ }
      URL.revokeObjectURL(objectUrl);
      resolve(duration && Number.isFinite(duration) && duration > 0 ? duration : undefined);
    };
    const onMetadata = () => finish(audio.duration);
    const onError = () => finish();
    const timer = window.setTimeout(() => finish(), DURATION_PROBE_TIMEOUT_MS);
    audio.preload = "metadata";
    audio.addEventListener("loadedmetadata", onMetadata);
    audio.addEventListener("error", onError);
    try {
      audio.src = objectUrl;
      audio.load();
    } catch {
      finish();
    }
  });
}

export async function addLocalAudioFiles(
  files: Iterable<File>,
  options?: { onProgress?: (done: number, total: number, fileName: string) => void },
): Promise<AddLocalFilesResult> {
  const all = Array.from(files).filter(isSupportedLocalAudioFile);
  const existingTracks = await listTracksFromDatabase();
  const fingerprints = new Set(existingTracks.map(track => track.fingerprint));
  const result: AddLocalFilesResult = { added: [], skipped: 0, failed: [] };
  const addedTracks: LocalTrackRecord[] = [];
  let index = 0;

  for (const file of all) {
    index++;
    options?.onProgress?.(index, all.length, file.name);
    const fingerprint = localAudioFingerprint(file);
    if (fingerprints.has(fingerprint)) {
      result.skipped++;
      continue;
    }
    try {
      const [tags, duration] = await Promise.all([
        readLocalAudioTags(file, file.name),
        probeAudioDuration(file),
      ]);
      const fallback = metadataFromFileName(file.name);
      const record: LocalTrackRecord = {
        id: newLocalId(),
        title: tags.title?.trim() || fallback.title,
        artist: tags.artist?.trim() || fallback.artist,
        album: tags.album?.trim() || undefined,
        trackNumber: tags.trackNumber ?? fallback.trackNumber,
        duration,
        mimeType: file.type || undefined,
        fileName: file.name,
        size: file.size,
        fingerprint,
        hasArtwork: !!tags.artwork,
        addedAt: Date.now(),
      };
      await saveTrack({ record, audio: file, artwork: tags.artwork });
      fingerprints.add(fingerprint);
      addedTracks.push(record);
      result.added.push(record);
    } catch (error) {
      result.failed.push({ name: file.name, reason: friendlyStorageError(error).message });
    }
  }

  if (addedTracks.length > 0) {
    try {
      await refreshLocalLibrary();
    } catch {
      // The files are stored even if re-reading the list failed; merge what this import saved.
      setSnapshot(previous => {
        const byId = new Map([...addedTracks, ...existingTracks, ...previous.tracks].map(track => [track.id, track]));
        return { tracks: [...byId.values()].sort((a, b) => b.addedAt - a.addedAt), loading: false, loaded: true, error: undefined };
      });
    }
  }
  return result;
}

/** Convert a stored local record into the player's universal Track shape. */
export function localRecordToTrack(record: LocalTrackRecord): Track {
  return {
    id: `${LOCAL_TRACK_URL_PREFIX}${record.id}`,
    localId: record.id,
    source: "local",
    url: `${LOCAL_TRACK_URL_PREFIX}${record.id}`,
    title: record.title,
    artist: record.artist,
    album: record.album,
    trackNumber: record.trackNumber,
    duration: record.duration,
    mimeType: record.mimeType,
    pubkey: "",
    kind: "music",
    topics: [],
    createdAt: Math.floor(record.addedAt / 1000),
  };
}

const audioUrlCache = new Map<string, string>();
const pendingAudioUrls = new Map<string, Promise<string | undefined>>();
const artworkUrlCache = new Map<string, string | null>();
const pendingArtworkUrls = new Map<string, Promise<string | undefined>>();

/** Synchronously available blob URL for a local file, if it was already resolved this session. */
export function getCachedLocalAudioUrl(id: string): string | undefined {
  return audioUrlCache.get(id);
}

/** Resolve a local recording to a session blob URL. Returns undefined when the file is gone. */
export function resolveLocalAudioUrl(id: string): Promise<string | undefined> {
  const cached = audioUrlCache.get(id);
  if (cached) return Promise.resolve(cached);
  const pending = pendingAudioUrls.get(id);
  if (pending) return pending;
  const promise = getBlobRecord(id)
    .then(record => {
      if (!record?.audio) return undefined;
      const existing = audioUrlCache.get(id);
      if (existing) return existing;
      const url = URL.createObjectURL(record.audio);
      audioUrlCache.set(id, url);
      return url;
    })
    .catch(() => undefined)
    .finally(() => {
      pendingAudioUrls.delete(id);
    });
  pendingAudioUrls.set(id, promise);
  return promise;
}

function revokeLocalAudioUrl(id: string): void {
  const url = audioUrlCache.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    audioUrlCache.delete(id);
  }
}

export function getCachedLocalArtworkUrl(id: string): string | null | undefined {
  return artworkUrlCache.get(id);
}

/** Resolve embedded cover art to a session blob URL. Cached negative results avoid repeated lookups. */
export function resolveLocalArtworkUrl(id: string): Promise<string | undefined> {
  if (artworkUrlCache.has(id)) return Promise.resolve(artworkUrlCache.get(id) ?? undefined);
  const pending = pendingArtworkUrls.get(id);
  if (pending) return pending;
  const promise = getBlobRecord(id)
    .then(record => {
      if (!record?.artwork) {
        artworkUrlCache.set(id, null);
        return undefined;
      }
      const url = URL.createObjectURL(record.artwork);
      artworkUrlCache.set(id, url);
      return url;
    })
    .catch(() => {
      artworkUrlCache.set(id, null);
      return undefined;
    })
    .finally(() => {
      pendingArtworkUrls.delete(id);
    });
  pendingArtworkUrls.set(id, promise);
  return promise;
}

function revokeLocalArtworkUrl(id: string): void {
  const url = artworkUrlCache.get(id);
  if (url) URL.revokeObjectURL(url);
  artworkUrlCache.delete(id);
}

function revokeAllLocalUrls(): void {
  for (const url of audioUrlCache.values()) URL.revokeObjectURL(url);
  for (const url of artworkUrlCache.values()) if (url) URL.revokeObjectURL(url);
  audioUrlCache.clear();
  artworkUrlCache.clear();
}

export interface LocalStorageEstimate {
  usage?: number;
  quota?: number;
  persisted?: boolean;
}

export async function getLocalStorageEstimate(): Promise<LocalStorageEstimate> {
  const result: LocalStorageEstimate = {};
  try {
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate();
      if (typeof estimate.usage === "number") result.usage = estimate.usage;
      if (typeof estimate.quota === "number") result.quota = estimate.quota;
    }
  } catch { /* The browser did not provide an estimate. */ }
  try {
    if (navigator.storage?.persisted) result.persisted = await navigator.storage.persisted();
  } catch { /* Persistence status is optional. */ }
  return result;
}

export async function requestPersistentLocalStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* Denied or unsupported. */ }
  return false;
}
