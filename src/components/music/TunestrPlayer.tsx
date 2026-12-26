import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { TunestrPlayerContext } from '@/lib/tunestrPlayerContext';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { ExternalLink, Headphones, Maximize2, Minus, PictureInPicture2, ShieldAlert, X } from 'lucide-react';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools';
import { parseN94Stream, parseTunestrStreamEvent, type TunestrStream } from '@/hooks/useTunestrStreams';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { StreamSatsControl, StreamSatsProvider } from '@/components/music/StreamSatsControl';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { accountStorageKey, cn } from '@/lib/utils';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useVideoVolume } from '@/hooks/useVideoVolume';
import { PlayerContext } from '@/contexts/PlayerContext';
import { classifyStreamPlayback, sanitizeUrl } from '@/lib/sanitize';
import { recordVideoSeconds, recordVideoStart } from '@/lib/listeningAnalytics';
import { odyseeUrls, type OdyseeVideo } from '@/lib/odysee';

const N94StreamPlayer = lazy(() => import('@/components/music/N94StreamPlayer').then(module => ({ default: module.N94StreamPlayer })));

type PlayerSize = 'small' | 'medium' | 'large';

type VideoStream = TunestrStream | OdyseeVideo;

/** Show the publisher's host for a stream, falling back to a generic label. */
function streamHostLabel(stream: TunestrStream): string {
  const external = sanitizeUrl(stream.externalUrl);
  if (!external) return 'Nostr';
  try {
    return new URL(external).hostname.replace(/^www\./, '');
  } catch {
    return 'Nostr';
  }
}

function supportsAudioOnly(stream: VideoStream): stream is TunestrStream {
  if (stream.format !== 'nip53' || !stream.isLive) return false;
  const type = classifyStreamPlayback(stream.url).type;
  return type === 'video' || type === 'hls';
}

const STREAM_START_TIMEOUT_MS = 15_000;

/** Desktop Chromium reports "maybe" for HLS but cannot demux an .m3u8 without hls.js. */
function hasNativeHls(video: HTMLVideoElement): boolean {
  if (!video.canPlayType('application/vnd.apple.mpegurl')) return false;
  return /Android/.test(navigator.userAgent) || !/Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent);
}

const VIDEO_SESSION_KEY = 'ostrify:tunestr-player:v1';

type SavedVideoPlayer = {
  stream: VideoStream;
  docked: boolean;
  minimized: boolean;
  size: PlayerSize;
  position: number;
  playing: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function restoreVideoPlayer(owner: string): SavedVideoPlayer | null {
  try {
    const raw = sessionStorage.getItem(accountStorageKey(sessionStorage, VIDEO_SESSION_KEY, owner));
    if (!raw || raw.length > 256_000) return null;
    const saved: unknown = JSON.parse(raw);
    if (!isRecord(saved) || !isRecord(saved.stream)) return null;
    const value = saved.stream;
    let stream: VideoStream | null = null;
    if (value.format === 'odysee') {
      if (typeof value.name !== 'string' || typeof value.claimId !== 'string' || typeof value.title !== 'string' || !value.title.trim()) return null;
      const candidate: OdyseeVideo = { format: 'odysee', id: `odysee:${value.claimId}`, name: value.name, claimId: value.claimId, title: value.title, creator: typeof value.creator === 'string' ? value.creator : 'Odysee' };
      if (!odyseeUrls(candidate)) return null;
      stream = candidate;
    } else if (value.format === 'n94') {
      const event = value.event;
      if (!isRecord(event) || event.kind !== 1053 || typeof event.id !== 'string' || typeof event.pubkey !== 'string' || typeof event.sig !== 'string' || typeof event.content !== 'string' || typeof event.created_at !== 'number' || !Array.isArray(event.tags) || !event.tags.every(tag => Array.isArray(tag) && tag.every(part => typeof part === 'string'))) return null;
      const signed = event as unknown as NostrEvent;
      if (!verifyEvent(signed)) return null;
      stream = parseN94Stream(signed);
    } else if (value.format === 'nip53') {
      if (isRecord(value.event) && value.event.kind === 30311 && typeof value.event.id === 'string' && typeof value.event.pubkey === 'string' && typeof value.event.sig === 'string' && typeof value.event.content === 'string' && typeof value.event.created_at === 'number' && Array.isArray(value.event.tags) && value.event.tags.every(tag => Array.isArray(tag) && tag.every(part => typeof part === 'string'))) {
        const signed = value.event as unknown as NostrEvent;
        if (verifyEvent(signed)) stream = parseTunestrStreamEvent(signed);
      }
      const url = typeof value.url === 'string' ? sanitizeUrl(value.url) : undefined;
      if (typeof value.id !== 'string' || !value.id || typeof value.title !== 'string' || !value.title.trim() || !url || typeof value.isLive !== 'boolean') return null;
      const externalUrl = typeof value.externalUrl === 'string' ? sanitizeUrl(value.externalUrl) : undefined;
      const createdAt = typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? value.createdAt : 0;
      stream ??= {
        id: value.id, title: value.title, summary: typeof value.summary === 'string' ? value.summary : undefined,
        url, externalUrl: externalUrl ?? url, createdAt, status: value.isLive ? 'live' : 'ended', isLive: value.isLive, format: 'nip53', origin: 'tunestr',
        track: { id: value.id, title: value.title, url, pubkey: '', kind: 'music', source: 'tunestr', topics: [], createdAt },
      };
    }
    if (!stream) return null;
    return {
      stream,
      docked: saved.docked !== false,
      minimized: saved.docked !== false && saved.minimized === true,
      size: saved.size === 'medium' || saved.size === 'large' ? saved.size : 'small',
      position: typeof saved.position === 'number' && Number.isFinite(saved.position) && saved.position >= 0 ? saved.position : 0,
      playing: saved.playing === true,
    };
  } catch {
    return null;
  }
}

function saveVideoPlayer(owner: string, value: SavedVideoPlayer | null) {
  try {
    const key = accountStorageKey(sessionStorage, VIDEO_SESSION_KEY, owner);
    if (!value) sessionStorage.removeItem(key);
    else {
      const { stream } = value;
      sessionStorage.setItem(key, JSON.stringify({
        ...value,
        stream: stream.format === 'odysee' ? {
          format: stream.format, id: stream.id, title: stream.title, creator: stream.creator, name: stream.name, claimId: stream.claimId,
        } : {
          id: stream.id, title: stream.title, summary: stream.summary, url: stream.url, externalUrl: stream.externalUrl,
          createdAt: stream.createdAt, isLive: stream.isLive, format: stream.format,
          ...(stream.event ? { event: stream.event } : {}),
        },
      }));
    }
  } catch {
    // Playback remains available even if browser storage is disabled.
  }
}

export function TunestrPlayerProvider({ children }: { children: ReactNode }) {
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? 'anonymous';
  return <TunestrPlayerSession key={owner} owner={owner}>{children}</TunestrPlayerSession>;
}

function TunestrPlayerSession({ children, owner }: { children: ReactNode; owner: string }) {
  const { pathname, search } = useLocation();
  const location = `${pathname}${search}`;
  const previousLocation = useRef(location);
  const [saved] = useState(() => restoreVideoPlayer(owner));
  const [stream, setStream] = useState<VideoStream | null>(saved?.stream ?? null);
  const [streamEnded, setStreamEnded] = useState(false);
  const [audioOnly, setAudioOnly] = useState(false);
  const [playback, setPlayback] = useState<'playing' | 'paused' | 'unknown'>('unknown');
  const audioPlayer = useContext(PlayerContext);
  const setVideoActive = audioPlayer?.setVideoActive;
  const [docked, setDocked] = useState(saved?.docked ?? true);
  const [minimized, setMinimized] = useState(saved?.minimized ?? false);
  const [size, setSize] = useState<PlayerSize>(saved?.size ?? 'small');
  const [contentPane, setContentPane] = useState<HTMLDivElement | null>(null);
  const playbackRef = useRef({ position: saved?.position ?? 0, playing: saved?.playing ?? true });
  const [restored, setRestored] = useState(() => !!saved);
  const lastPlaybackWrite = useRef(0);
  const videoAnalyticsRef = useRef<{ onPlaying: () => void; onStopped: () => void } | null>(null);

  // Count a viewing session on the first actual playing event after opening a
  // native player. Pauses, buffering and layout changes do not start new sessions.
  useEffect(() => {
    if (!stream || stream.format === 'odysee' || (stream.format !== 'n94' && !['video', 'hls'].includes(classifyStreamPlayback(stream.url).type))) return;
    const item = { id: stream.id, title: stream.title, kind: stream.isLive ? 'live' as const : 'recording' as const };
    let started = false;
    let active = false;
    let previous = 0;
    const flush = () => {
      if (!active) return;
      const now = Date.now();
      recordVideoSeconds(item, Math.max(0, (now - previous) / 1000), owner);
      previous = now;
    };
    const onPlaying = () => {
      if (!started) { recordVideoStart(item, owner); started = true; }
      if (!active) { active = true; previous = Date.now(); }
    };
    const onStopped = () => { flush(); active = false; };
    const timer = window.setInterval(flush, 5000);
    const onPageHide = () => onStopped();
    window.addEventListener('pagehide', onPageHide);
    videoAnalyticsRef.current = { onPlaying, onStopped };
    return () => {
      onStopped();
      window.clearInterval(timer);
      window.removeEventListener('pagehide', onPageHide);
      videoAnalyticsRef.current = null;
    };
  }, [stream, owner]);

  const hasVideo = !!stream && !audioOnly;
  const startAudioOnly = (nextStream: TunestrStream) => {
    if (!supportsAudioOnly(nextStream) || nextStream.id !== stream?.id) return;
    setVideoActive?.(false);
    setAudioOnly(true);
    audioPlayer?.playStation(nextStream.track);
  };
  const returnToVideo = () => {
    setVideoActive?.(true);
    setAudioOnly(false);
    setMinimized(false);
    setDocked(false);
  };
  useEffect(() => {
    setVideoActive?.(hasVideo);
    return () => setVideoActive?.(false);
  }, [hasVideo, setVideoActive]);

  useEffect(() => {
    if (previousLocation.current === location) return;
    previousLocation.current = location;
    if (stream && !docked) {
      setSize('small');
      setDocked(true);
    }
  }, [location, stream, docked]);

  useEffect(() => {
    saveVideoPlayer(owner, stream ? { stream, docked, minimized, size, ...playbackRef.current } : null);
  }, [stream, docked, minimized, size, owner]);

  const savePlayback = (position: number, playing: boolean) => {
    const changedPlaying = playbackRef.current.playing !== playing;
    playbackRef.current = { position, playing };
    setPlayback(playing ? 'playing' : 'paused');
    const now = Date.now();
    if (stream && (changedPlaying || now - lastPlaybackWrite.current >= 5_000)) {
      lastPlaybackWrite.current = now;
      saveVideoPlayer(owner, { stream, docked, minimized, size, position, playing });
    }
  };

  useEffect(() => {
    const saveOnPageHide = () => {
      if (stream) saveVideoPlayer(owner, { stream, docked, minimized, size, ...playbackRef.current });
    };
    window.addEventListener('pagehide', saveOnPageHide);
    return () => window.removeEventListener('pagehide', saveOnPageHide);
  }, [stream, docked, minimized, size, owner]);

  const player = stream && !audioOnly && <TunestrVideoPlayer
    key={stream.id}
    stream={stream}
    docked={docked}
    minimized={minimized}
    size={size}
    initialPosition={saved?.stream.id === stream.id && restored ? saved.position : 0}
    initialPlaying={saved?.stream.id === stream.id && restored ? saved.playing : true}
    onPlaybackChange={savePlayback}
    onAnalyticsState={playing => playing ? videoAnalyticsRef.current?.onPlaying() : videoAnalyticsRef.current?.onStopped()}
    onStreamEnded={() => setStreamEnded(true)}
    onAudioOnly={startAudioOnly}
    onSizeChange={setSize}
    onDock={() => { setMinimized(false); setDocked(true); }}
    onMinimize={() => { setDocked(true); setMinimized(true); }}
    onUnminimize={() => setMinimized(false)}
    onRestore={() => { setMinimized(false); setDocked(false); }}
    onClose={() => { saveVideoPlayer(owner, null); setVideoActive?.(false); setAudioOnly(false); setPlayback('unknown'); setMinimized(false); setDocked(true); setStreamEnded(false); setStream(null); }}
  />;

  const openVideo = (nextStream: VideoStream) => {
    if (nextStream.format === 'odysee' && !odyseeUrls(nextStream)) return;
    setVideoActive?.(true);
    setAudioOnly(false);
    setRestored(false);
    playbackRef.current = { position: 0, playing: true };
    setPlayback('unknown');
    setStreamEnded(false);
    setStream(nextStream);
    setMinimized(false);
    setSize('small');
    setDocked(false);
  };

  const satsStream = stream && stream.format !== 'odysee' && stream.event && verifyEvent(stream.event) ? stream : null;

  return <StreamSatsProvider stream={satsStream} ended={streamEnded}>
    <TunestrPlayerContext.Provider value={{ openStream: openVideo, openOdysee: openVideo, setContentPane, expanded: !!stream && !docked && !audioOnly, audioOnly, returnToVideo, stream, playback }}>
      {children}
      {contentPane ? createPortal(player, contentPane) : player}
    </TunestrPlayerContext.Provider>
  </StreamSatsProvider>;
}

function TunestrVideoSurface({ stream, initialPosition, initialPlaying, onPlaybackChange, onAnalyticsState, onStreamEnded, onAudioOnly }: { stream: TunestrStream; initialPosition: number; initialPlaying: boolean; onPlaybackChange: (position: number, playing: boolean) => void; onAnalyticsState: (playing: boolean) => void; onStreamEnded?: () => void; onAudioOnly?: (stream: TunestrStream) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [audioOnly, setAudioOnly] = useState(false);
  const nativeFallback = useRef(false);
  const positionRestored = useRef(false);
  const autoplayAttempted = useRef(false);
  const source = classifyStreamPlayback(stream.url);
  const sourceType = source.type;
  const { onVolumeChange } = useVideoVolume(videoRef, `${stream.id}:${sourceType}`);
  const sourceUrl = source.type === 'unsupported' ? undefined : source.url;
  const externalUrl = sanitizeUrl(stream.externalUrl);

  useEffect(() => {
    setError(null);
    setAutoplayBlocked(false);
    setLoading(true);
    setAudioOnly(false);
    nativeFallback.current = false;
  }, [sourceType, sourceUrl, stream.id]);

  useEffect(() => {
    if (!loading || sourceType === 'embed' || sourceType === 'unsupported') return;
    const timer = window.setTimeout(() => {
      setLoading(false);
      setError(current => current ?? 'This stream didn’t start. It may have ended — open the stream source to check.');
    }, STREAM_START_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [loading, sourceType, sourceUrl, stream.id]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || sourceType !== 'hls' || !sourceUrl) return;
    setError(null);

    // Prefer hls.js when MSE is available; some browsers claim native HLS
    // support but cannot decode every live playlist. Safari falls back to native.
    let disposed = false;
    let player: import('hls.js').default | undefined;
    void import('hls.js').then(({ default: Hls }) => {
      if (disposed) return;
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = sourceUrl;
        else setError('This browser does not support HLS video playback. Open the stream source in a new tab.');
        return;
      }
      player = new Hls({
        enableWorker: false,
        lowLatencyMode: true,
        // HLS manifests can reference other resources; only request HTTPS URLs.
        xhrSetup: (xhr, url) => {
          const safe = sanitizeUrl(url);
          // Throwing alone is insufficient: hls.js retries setup after opening
          // the request. Abort it explicitly and do not throw on the retry.
          if (!safe) {
            xhr.abort();
            if (!disposed) setError('This stream referenced an unsafe URL and was blocked.');
            return;
          }
          xhr.open('GET', safe, true);
          xhr.withCredentials = false;
        },
        fetchSetup: (context, init) => {
          const safe = sanitizeUrl(context.url);
          if (!safe) throw new Error('The stream referenced an unsafe URL.');
          return new Request(safe, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' });
        },
      });
      player.loadSource(sourceUrl);
      player.attachMedia(video);
      player.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal || disposed) return;
        // Log the hls.js failure reason so a desktop-only failure can be diagnosed from the console.
        console.warn(`[TuneStr] fatal HLS error: ${JSON.stringify({ type: data.type, details: data.details, status: data.response?.code, url: data.url, reason: data.err?.message })}`);
        player?.destroy();
        player = undefined;
        const message = 'The live stream could not be loaded. Please try opening the stream source directly.';
        // hls.js can fail on a manifest that the browser's own HLS support still plays, as on mobile
        // Safari. Hand the stream to the native player before giving up, but keep the error visible
        // until native playback proves it can load the stream.
        if (hasNativeHls(video)) {
          nativeFallback.current = true;
          setError(message);
          video.src = sourceUrl;
          video.load();
          return;
        }
        setLoading(false);
        setError(message);
      });
    }).catch(() => { if (!disposed) setError('The HLS player could not be loaded. Open the stream source in a new tab.'); });
    return () => { disposed = true; player?.destroy(); video.pause(); video.removeAttribute('src'); video.load(); };
  }, [sourceType, sourceUrl, stream.id]);

  if (source.type === 'embed') return <iframe
    key={stream.id}
    src={source.url}
    title={stream.title}
    sandbox="allow-scripts allow-same-origin"
    referrerPolicy="no-referrer"
    allow="autoplay; fullscreen; picture-in-picture"
    allowFullScreen
    className="aspect-video w-full border-0 bg-black"
  />;

  if (source.type === 'unsupported') return <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-black px-6 text-center text-white">
    <ShieldAlert className="size-8 text-white/70" aria-hidden="true" />
    <p className="font-semibold">{stream.isLive ? 'This live stream can’t be played here' : 'This recording doesn’t link to a playable video'}</p>
    <p className="max-w-md text-sm text-white/75">{externalUrl ? 'The publisher’s link isn’t a video file Ostrify can play. You can open it on the publisher’s site, which Ostrify doesn’t control.' : 'No valid HTTPS source is available for this stream.'}</p>
    {externalUrl && <><p className="max-w-full break-all text-xs text-white/75">Source: {new URL(externalUrl).hostname}</p><Button asChild variant="secondary" className="rounded-full"><a href={externalUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4 shrink-0" /> Open source in a new tab</a></Button></>}
  </div>;

  return <div className="relative aspect-video w-full bg-black">
    <video ref={videoRef} src={source.type === 'video' ? source.url : undefined} controls playsInline className="size-full" aria-label={stream.title} onVolumeChange={onVolumeChange}
      onCanPlay={event => {
        setLoading(false);
        if (!initialPlaying || autoplayAttempted.current) return;
        autoplayAttempted.current = true;
        void event.currentTarget.play().catch(() => setAutoplayBlocked(true));
      }}
      onLoadedMetadata={event => {
        const video = event.currentTarget;
        if (nativeFallback.current) {
          nativeFallback.current = false;
          setError(null);
          setLoading(false);
        }
        if (video.videoWidth === 0 && video.videoHeight === 0) {
          setAudioOnly(true);
          setLoading(false);
        }
        if (!positionRestored.current && !stream.isLive && initialPosition > 0 && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(initialPosition, Math.max(0, video.duration - 0.1));
          positionRestored.current = true;
        }
      }}
      onTimeUpdate={event => onPlaybackChange(stream.isLive ? 0 : event.currentTarget.currentTime, !event.currentTarget.paused)}
      onPlay={event => { setAutoplayBlocked(false); onPlaybackChange(stream.isLive ? 0 : event.currentTarget.currentTime, true); }}
      onPlaying={event => { if (event.currentTarget.videoWidth > 0) setAudioOnly(false); setLoading(false); onAnalyticsState(true); }}
      onWaiting={() => onAnalyticsState(false)}
      onSeeking={() => onAnalyticsState(false)}
      onSeeked={event => { if (!event.currentTarget.paused && event.currentTarget.readyState >= 3) onAnalyticsState(true); }}
      onPause={event => { onAnalyticsState(false); onPlaybackChange(stream.isLive ? 0 : event.currentTarget.currentTime, false); }}
      onEnded={event => { onAnalyticsState(false); onPlaybackChange(stream.isLive ? 0 : event.currentTarget.currentTime, false); onStreamEnded?.(); }}
      onError={event => { setLoading(false); onAnalyticsState(false); onPlaybackChange(stream.isLive ? 0 : event.currentTarget.currentTime, false); setError('This video could not be loaded. Check the source or try again.'); }} />
    {error || autoplayBlocked
      ? <div role="status" className="absolute inset-x-3 bottom-14 rounded-lg bg-black/80 p-3 text-sm text-white">{error || 'Press play to resume this video.'}</div>
      : loading
        ? <div role="status" className="absolute inset-x-3 bottom-14 rounded-lg bg-black/80 p-3 text-sm text-white">Connecting to stream…</div>
        : audioOnly
          ? <div role="status" className="absolute inset-x-3 bottom-14 flex items-center justify-between gap-3 rounded-lg bg-black/80 p-3 text-sm text-white">
            <span>This stream is audio only.</span>
            {onAudioOnly && <Button type="button" variant="secondary" size="sm" onClick={() => onAudioOnly(stream)}>Listen in audio player</Button>}
          </div>
          : null}
  </div>;
}

function TunestrVideoPlayer({ stream, docked, minimized, size, initialPosition, initialPlaying, onPlaybackChange, onAnalyticsState, onStreamEnded, onAudioOnly, onSizeChange, onDock, onMinimize, onUnminimize, onRestore, onClose }: {
  stream: VideoStream;
  docked: boolean;
  minimized: boolean;
  size: PlayerSize;
  initialPosition: number;
  initialPlaying: boolean;
  onPlaybackChange: (position: number, playing: boolean) => void;
  onAnalyticsState: (playing: boolean) => void;
  onStreamEnded: () => void;
  onAudioOnly: (stream: TunestrStream) => void;
  onSizeChange: (size: PlayerSize) => void;
  onDock: () => void;
  onMinimize: () => void;
  onUnminimize: () => void;
  onRestore: () => void;
  onClose: () => void;
}) {
  const odysee = stream.format === 'odysee' ? odyseeUrls(stream) : null;
  const sourceUrl = stream.format === 'odysee' ? odysee?.external : sanitizeUrl(stream.externalUrl);
  const hasEmbeddedPlayer = stream.format === 'odysee' ? !!odysee : stream.format === 'n94' && !!stream.event && !!stream.variant || classifyStreamPlayback(stream.url).type !== 'unsupported';
  const usesExternalEmbed = stream.format === 'odysee' ? !!odysee : stream.format !== 'n94' && classifyStreamPlayback(stream.url).type === 'embed';
  const widths = {
    small: '!w-[min(320px,calc(100vw-1.5rem),calc(177.78dvh-21.34rem))]',
    medium: '!w-[min(420px,calc(100vw-1.5rem),calc(177.78dvh-21.34rem))]',
    large: '!w-[min(560px,calc(100vw-1.5rem),calc(177.78dvh-21.34rem))]',
  };
  // Streaming sats puts its minimized session bar here, between the title row and the video.
  // It stays empty, and takes no space, while no session is running.
  const [satsBar, setSatsBar] = useState<HTMLDivElement | null>(null);

  // Keep the same non-modal dialog and video element mounted as the layout changes.
  // Recreating the dialog or video would interrupt live streams and embedded players.
  return <Dialog open modal={false} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent
      className={cn(
        '!z-[60] !max-w-none !gap-0 !overflow-hidden !border-border/80 !bg-card !p-0',
        docked
          ? cn('!fixed !left-auto !top-auto !right-3 !bottom-[calc(7.5rem+env(safe-area-inset-bottom))] !translate-x-0 !translate-y-0 !rounded-2xl !shadow-2xl sm:!right-5 sm:!bottom-[calc(6.5rem+env(safe-area-inset-bottom))]', minimized ? '!w-[min(240px,calc(100vw-1.5rem))]' : widths[size])
          : '!absolute !inset-0 !h-full !w-full !translate-x-0 !translate-y-0 !rounded-none !border-0 !shadow-none',
      )}
      showPortal={false}
      showOverlay={false}
      showCloseButton={false}
      onEscapeKeyDown={event => { event.preventDefault(); if (!docked) onDock(); }}
      onInteractOutside={event => event.preventDefault()}
      onOpenAutoFocus={event => event.preventDefault()}
    >
      <div className={cn('overflow-hidden bg-card', !docked && 'flex h-full min-h-0 flex-col')}>
        <div className="flex min-h-14 shrink-0 items-center justify-between gap-1 border-b border-border/60 bg-card px-2 py-2 sm:px-3">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-semibold leading-5">{stream.title || 'TuneStr stream'}</DialogTitle>
            <DialogDescription className="sr-only">{stream.format === 'odysee' ? `Odysee video by ${stream.creator}` : stream.summary || 'TuneStr video stream on Nostr.'}</DialogDescription>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {stream.format !== 'odysee' && stream.isLive && <span className="relative flex size-2 shrink-0"><span className="absolute inline-flex size-full animate-ping rounded-full bg-red-500 opacity-60 motion-reduce:animate-none" /><span className="relative inline-flex size-2 rounded-full bg-red-500" /></span>}
              <span className="min-w-0 truncate" title={stream.format === 'odysee' ? stream.creator : undefined}>{stream.format === 'odysee' ? stream.creator : stream.isLive ? 'LIVE' : 'Recording'}</span>
              <span className="shrink-0" aria-hidden="true">·</span>
              <span className="min-w-0 truncate">{stream.format === 'odysee' ? 'Odysee' : streamHostLabel(stream)}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!minimized && supportsAudioOnly(stream) && <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5 px-3" title="Play this stream’s audio in the player bar" onClick={() => onAudioOnly(stream)}><Headphones aria-hidden="true" className="size-4" /><span>Audio</span></Button>}
            {!minimized && stream.format !== 'odysee' && stream.event && verifyEvent(stream.event) && <PlayerZapButton key={stream.event.id} track={{ ...stream.track, artistPubkey: undefined, pubkey: stream.event.pubkey }} video className="size-9 text-primary" />}
            {stream.format !== 'odysee' && stream.event && verifyEvent(stream.event) && <StreamSatsControl stream={stream} minimized={minimized} barContainer={satsBar} />}
            {!minimized && <div role="group" aria-label="Player size" className="flex items-center rounded-lg border border-border/70 bg-background/60 p-0.5">
              {(['small', 'medium', 'large'] as const).map(option => <button
                key={option}
                type="button"
                aria-label={`${option[0].toUpperCase()}${option.slice(1)} player`}
                aria-pressed={docked && size === option}
                title={`${option[0].toUpperCase()}${option.slice(1)} player`}
                onClick={() => { onSizeChange(option); onDock(); }}
                className={cn('flex size-7 items-center justify-center rounded-md text-xs font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary', docked && size === option && 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground')}
              >{option[0].toUpperCase()}</button>)}
            </div>}
            {docked && <Button type="button" variant="ghost" size="icon" className="size-9" aria-label={minimized ? 'Restore player' : 'Minimize player'} title={minimized ? 'Restore player' : 'Minimize player'} onClick={minimized ? onUnminimize : onMinimize}>{minimized ? <Maximize2 className="size-4" /> : <Minus className="size-4" />}</Button>}
            {!minimized && (docked
              ? <Button type="button" variant="ghost" size="icon" className="size-9" aria-label="Expand player" title="Expand player" onClick={onRestore}><Maximize2 className="size-4" /></Button>
              : <Button type="button" variant="ghost" size="icon" className="size-9" aria-label="Dock player" title="Dock player" onClick={onDock}><PictureInPicture2 className="size-4" /></Button>)}
            <Button type="button" variant="ghost" size="icon" className="size-9" aria-label="Close player" title="Close player" onClick={onClose}><X className="size-4" /></Button>
          </div>
        </div>
        {!minimized && <div ref={setSatsBar} className="shrink-0 empty:hidden" />}
        <div inert={minimized} aria-hidden={minimized} className={cn(minimized && 'pointer-events-none absolute h-px w-px overflow-hidden opacity-0', !docked && 'flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black [&>div]:!h-full [&>div]:!w-full [&>div]:!aspect-auto [&>iframe]:!h-full [&>iframe]:!w-full [&>iframe]:!aspect-auto')}>
          {stream.format === 'odysee' && odysee
            ? <iframe src={odysee.embed} title={`${stream.title} — Odysee player`} sandbox="allow-scripts allow-same-origin allow-presentation" referrerPolicy="no-referrer" allow="autoplay; fullscreen; picture-in-picture" allowFullScreen className="aspect-video w-full border-0 bg-black" />
            : stream.format === 'n94' && stream.event && stream.variant
              ? <Suspense fallback={<div role="status" className="aspect-video w-full bg-black" aria-label="Loading TuneStr player" />}><N94StreamPlayer key={stream.id} event={stream.event} variant={stream.variant} initialPlaying={initialPlaying} onPlaybackChange={onPlaybackChange} onAnalyticsState={onAnalyticsState} onStreamEnded={onStreamEnded} /></Suspense>
              : stream.format !== 'odysee' ? <TunestrVideoSurface stream={stream} initialPosition={initialPosition} initialPlaying={initialPlaying} onPlaybackChange={onPlaybackChange} onAnalyticsState={onAnalyticsState} onStreamEnded={onStreamEnded} onAudioOnly={supportsAudioOnly(stream) ? onAudioOnly : undefined} /> : null}
        </div>
        {!minimized && usesExternalEmbed && <p className="shrink-0 px-4 py-2 text-xs text-muted-foreground">This embedded video has its own volume controls. Ostrify’s global volume cannot adjust or mute it.</p>}
        {!minimized && hasEmbeddedPlayer && sourceUrl && (!docked || stream.format === 'odysee') && <div className="shrink-0 px-4 py-2"><a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-primary hover:underline">{stream.format === 'odysee' ? 'Open on Odysee' : 'Open stream source'}</a></div>}
      </div>
    </DialogContent>
  </Dialog>;
}

