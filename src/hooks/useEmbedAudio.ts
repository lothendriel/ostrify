import { useCallback, useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import type { Track } from '@/lib/music';
import { sanitizeUrl } from '@/lib/sanitize';

function isHlsSource(url: string, mimeType: string | undefined): boolean {
  if (mimeType === 'application/vnd.apple.mpegurl') return true;
  try {
    return /\.m3u8$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Stable per-track playback key; rebuilt track objects with the same sources do not reload. */
function trackSourceKey(track: Track | undefined): string {
  if (!track) return '';
  return JSON.stringify([track.id, track.url, track.mimeType ?? '', track.fallbackUrls ?? []]);
}

/**
 * Small, self-contained audio engine for the embeddable player. It deliberately
 * does not depend on PlayerProvider, so an embedded iframe never loads the full
 * app's queue, sync, or listening-status machinery.
 */
export function useEmbedAudio(tracks: Track[]) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | undefined>(undefined);
  const tracksRef = useRef(tracks);
  const indexRef = useRef(0);
  const pendingPlayRef = useRef(false);
  const [index, setIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string>();
  const [reloadToken, setReloadToken] = useState(0);

  const safeIndex = tracks.length > 0 ? Math.min(index, tracks.length - 1) : 0;
  const current = tracks[safeIndex];
  const currentKey = trackSourceKey(current);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    indexRef.current = safeIndex;
  }, [safeIndex]);

  const goToIndex = useCallback((nextIndex: number) => {
    indexRef.current = nextIndex;
    setIndex(nextIndex);
  }, []);

  // Persistent media element listeners live for the whole embed session.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onPlaying = () => {
      setIsLoading(false);
      setIsPlaying(true);
    };
    const onWaiting = () => setIsLoading(true);
    const onCanPlay = () => setIsLoading(false);
    const onTimeUpdate = () => setProgress(Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
    const onDurationChange = () => {
      const mediaDuration = audio.duration;
      setDuration(Number.isFinite(mediaDuration) && mediaDuration > 0
        ? mediaDuration
        : tracksRef.current[indexRef.current]?.duration ?? 0);
    };
    const onEnded = () => {
      const list = tracksRef.current;
      if (indexRef.current < list.length - 1) {
        pendingPlayRef.current = true;
        goToIndex(indexRef.current + 1);
      } else {
        pendingPlayRef.current = false;
        setIsPlaying(false);
        setProgress(0);
      }
    };

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('loadedmetadata', onDurationChange);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('loadedmetadata', onDurationChange);
      audio.removeEventListener('ended', onEnded);
    };
  }, [goToIndex]);

  // Load the selected track, trying its published fallback URLs before failing.
  // The effect runs on a stable source key, and reads the newest track object from
  // the ref so rebuilding the track array does not restart playback.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const trackIndex = Math.max(0, Math.min(indexRef.current, tracksRef.current.length - 1));
    const track = tracksRef.current[trackIndex];
    if (!track) {
      pendingPlayRef.current = false;
      setError(undefined);
      setIsLoading(false);
      setIsPlaying(false);
      setProgress(0);
      setDuration(0);
      return;
    }

    let cancelled = false;
    let sourceAttempt = 0;
    let hls: Hls | undefined;
    const sources = [track.url, ...(track.fallbackUrls ?? [])]
      .map(candidate => sanitizeUrl(candidate))
      .filter((candidate, position, all): candidate is string => !!candidate && all.indexOf(candidate) === position);

    setError(undefined);
    setProgress(0);
    setDuration(track.duration && track.duration > 0 ? track.duration : 0);
    setIsLoading(true);

    const attemptPlay = () => {
      if (cancelled || !pendingPlayRef.current) return;
      void audio.play().catch(error => {
        // The error listener or HLS failure handler reports real playback failures.
        // If the browser blocked autoplay, clear the pending intent so the next click plays.
        if (error instanceof DOMException && error.name === 'NotAllowedError') pendingPlayRef.current = false;
      });
    };

    const stopSource = () => {
      hls?.destroy();
      hls = undefined;
      hlsRef.current = undefined;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };

    const loadSource = () => {
      const src = sources[sourceAttempt];
      if (!src) {
        setError('This track has no playable audio URL.');
        setIsLoading(false);
        return;
      }
      if (isHlsSource(src, track.mimeType)) {
        if (audio.canPlayType('application/vnd.apple.mpegurl')) {
          audio.src = src;
          audio.load();
          attemptPlay();
          return;
        }
        void import('hls.js').then(({ default: HlsPlayer }) => {
          if (cancelled) return;
          if (!HlsPlayer.isSupported()) {
            setError('This browser cannot play HLS audio streams.');
            setIsLoading(false);
            return;
          }
          const player = new HlsPlayer({
            enableWorker: false,
            xhrSetup: (xhr, resource) => {
              const safe = sanitizeUrl(resource);
              if (!safe) { xhr.abort(); return; }
              xhr.open('GET', safe, true);
              xhr.withCredentials = false;
            },
            fetchSetup: (context, init) => {
              const safe = sanitizeUrl(context.url);
              if (!safe) throw new Error('Unsafe HLS URL');
              return new Request(safe, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' });
            },
          });
          hls = player;
          hlsRef.current = player;
          player.on(HlsPlayer.Events.MEDIA_ATTACHED, () => {
            if (!cancelled) attemptPlay();
          });
          player.on(HlsPlayer.Events.ERROR, (_event, data) => {
            if (!data.fatal || cancelled || hls !== player) return;
            if (sourceAttempt < sources.length - 1) {
              sourceAttempt += 1;
              stopSource();
              loadSource();
              return;
            }
            setError('Couldn’t play this audio stream. It may be offline, restricted, or incompatible.');
            setIsLoading(false);
            setIsPlaying(false);
          });
          player.loadSource(src);
          player.attachMedia(audio);
        }, () => {
          if (!cancelled) {
            setError('The audio player could not be loaded. Check your connection and try again.');
            setIsLoading(false);
          }
        });
        return;
      }
      audio.src = src;
      audio.load();
      attemptPlay();
    };

    const onError = () => {
      // hls.js reports fatal failures through its own ERROR event; ignore the audio
      // element's error events while an instance is attached so one failure cannot
      // advance two fallback URLs. A reset media element also clears `audio.error`.
      if (cancelled || hls) return;
      if (!audio.error || !audio.getAttribute('src')) return;
      if (sourceAttempt < sources.length - 1) {
        sourceAttempt += 1;
        stopSource();
        loadSource();
        return;
      }
      setError('Couldn’t play this track. It may be offline, restricted, or unavailable.');
      setIsLoading(false);
      setIsPlaying(false);
    };

    audio.addEventListener('error', onError);
    loadSource();

    return () => {
      cancelled = true;
      audio.removeEventListener('error', onError);
      stopSource();
    };
  }, [currentKey, reloadToken]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (pendingPlayRef.current || !audio.paused) {
      pendingPlayRef.current = false;
      audio.pause();
      setIsPlaying(false);
      return;
    }
    if (!current) return;
    pendingPlayRef.current = true;
    setError(undefined);
    void audio.play().catch(error => {
      // The error listener reports real failures; clear the pending intent when blocked.
      if (error instanceof DOMException && error.name === 'NotAllowedError') pendingPlayRef.current = false;
    });
  }, [current]);

  const selectTrack = useCallback((nextIndex: number) => {
    if (nextIndex === safeIndex) {
      togglePlay();
      return;
    }
    pendingPlayRef.current = true;
    goToIndex(nextIndex);
  }, [goToIndex, safeIndex, togglePlay]);

  const next = useCallback(() => {
    if (safeIndex < tracks.length - 1) {
      pendingPlayRef.current = true;
      goToIndex(safeIndex + 1);
    }
  }, [goToIndex, safeIndex, tracks.length]);

  const previous = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setProgress(0);
      return;
    }
    if (safeIndex > 0) {
      pendingPlayRef.current = true;
      goToIndex(safeIndex - 1);
    }
  }, [goToIndex, safeIndex]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(seconds)) return;
    const bounded = Math.max(0, Math.min(seconds, duration > 0 ? duration : seconds));
    try {
      audio.currentTime = bounded;
      setProgress(bounded);
    } catch {
      // Media that is not seekable yet (for example a live stream) ignores seeking.
    }
  }, [duration]);

  const retry = useCallback(() => {
    pendingPlayRef.current = true;
    setError(undefined);
    setReloadToken(value => value + 1);
  }, []);

  return {
    audioRef,
    current,
    index: safeIndex,
    hasNext: safeIndex < tracks.length - 1,
    hasPrevious: safeIndex > 0,
    isPlaying,
    isLoading,
    progress,
    duration,
    error,
    togglePlay,
    selectTrack,
    next,
    previous,
    seek,
    retry,
  };
}
