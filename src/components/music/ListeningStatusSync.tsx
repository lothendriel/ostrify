import { useCallback, useEffect, useRef, useState } from 'react';
import { noteOwnStatus } from "@/lib/friendsLive";
import { useNostr } from '@nostrify/react';
import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { isLocalTrack } from "@/lib/music";
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlayer } from '@/hooks/usePlayer';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import { getUserDataWriteRelays } from '@/lib/appRelays';
import { VIDEO_STATUS_SECONDS, musicStatusSeconds } from '@/lib/listeningStatus';
import { classifyStreamPlayback, sanitizeUrl } from '@/lib/sanitize';
import { encodeAudioDetailFallback } from '@/lib/audioDetail';
import { CLEAR_LISTENING_STATUS_EVENT, LISTENING_STATUS_CLEAR_RESULT_EVENT, useListeningSharing, type ListeningStatusClearResult } from '@/hooks/useListeningSharing';
import { useRemoteSigner } from '@/lib/remoteSigner';

/** Local keys and extensions keep the original coalescing windows (milliseconds). */
const LOCAL_STATUS_COALESCE_MS = { active: 3000, inactive: 1500 } as const;
/** Remote signers wait longer, so rapid skips and play/pause presses are one approval. */
const REMOTE_STATUS_COALESCE_MS = { active: 6000, inactive: 3000 } as const;

/**
 * Remember, per account on this device, that a non-empty status may still be live. A page reload or
 * closed tab can leave a status behind, and without this flag nothing would clear it next session.
 */
const pendingClearKey = (pubkey: string) => `ostrify:listening-status-pending-clear:${pubkey}`;
function hasPendingClear(pubkey: string): boolean {
  try { return localStorage.getItem(pendingClearKey(pubkey)) === 'true'; } catch { return false; }
}
function setPendingClear(pubkey: string, value: boolean): void {
  try {
    if (value) localStorage.setItem(pendingClearKey(pubkey), 'true');
    else localStorage.removeItem(pendingClearKey(pubkey));
  } catch {
    // Storage can be unavailable (private mode); the in-session clear still runs.
  }
}
/**
 * Remember, per account on this device, that an automatic clear of an old status failed (signer
 * denied or unanswered, or no relay accepted it). A failed clear is not retried on every load;
 * any successful status publish clears this again, and an explicit clear always runs.
 */
const failedClearKey = (pubkey: string) => `ostrify:listening-status-clear-failed:${pubkey}`;
function hasFailedClear(pubkey: string): boolean {
  try { return localStorage.getItem(failedClearKey(pubkey)) === 'true'; } catch { return false; }
}
function setFailedClear(pubkey: string, value: boolean): void {
  try {
    if (value) localStorage.setItem(failedClearKey(pubkey), 'true');
    else localStorage.removeItem(failedClearKey(pubkey));
  } catch {
    // Storage can be unavailable (private mode); the in-session marker still avoids a retry loop.
  }
}

/**
 * Send a status to every relay it belongs on. One relay refusing is not a failure: the status is live
 * wherever it landed, and the next track change publishes again.
 */
async function sendStatus(nostr: NPool, relays: string[], event: NostrEvent): Promise<void> {
  if (relays.length === 0) {
    await nostr.event(event, { signal: AbortSignal.timeout(5000) });
    return;
  }
  const outcomes = await Promise.allSettled(relays.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(5000) })));
  if (outcomes.some(outcome => outcome.status === 'fulfilled')) return;
  const reason = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')?.reason;
  throw reason instanceof Error ? reason : new Error('No relay accepted the listening status.');
}

/** Publish public NIP-38 music statuses when sharing is enabled, clearing on pause/disable. */
export function ListeningStatusSync() {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const { current, isPlaying, duration, videoActive, progress } = usePlayer();
  const { stream, playback } = useTunestrPlayer();
  const { enabled } = useListeningSharing();
  const sharingEnabledRef = useRef(enabled);
  sharingEnabledRef.current = enabled;
  // Progress moves constantly; it is read when a status is built so the effect does not re-run every tick.
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const last = useRef('');
  const sequence = useRef(0);
  const lastPublishedAt = useRef(0);
  // The user's own write relays, as published in their NIP-65 list, plus Ostrify's. Other clients
  // discover a status by looking at the author's relays, so it has to reach those too. Kept in a ref so
  // the publishing effect does not restart when the relay settings are re-read.
  const statusRelays = useRef<string[]>([]);
  statusRelays.current = user
    ? getUserDataWriteRelays(config.relayMetadata, config.userRelayMetadata, config.userRelayPubkey, user.pubkey, config.excludedUserRelays)
    : [];
  const publishStatus = useCallback(async (content: string, tags: string[][], expectedSequence: number) => {
    if (!user) return false;
    const wait = Math.max(0, (lastPublishedAt.current + 1) * 1000 - Date.now());
    if (wait) await new Promise<void>(resolve => window.setTimeout(resolve, wait));
    if (expectedSequence !== sequence.current || (content && !sharingEnabledRef.current)) return false;
    const createdAt = Math.floor(Date.now() / 1000);
    // Mark the status as possibly live before signing: a failed publish may still have reached some relays.
    if (content) setPendingClear(user.pubkey, true);
    const signed = await user.signer.signEvent({ kind: 30315, content, tags, created_at: createdAt });
    if (expectedSequence !== sequence.current || (content && !sharingEnabledRef.current)) return false;
    // Live friend links carry the signed status to friends right away, before relays are polled.
    noteOwnStatus(user.pubkey, signed);
    lastPublishedAt.current = createdAt;
    await sendStatus(nostr, statusRelays.current, signed);
    if (!content) setPendingClear(user.pubkey, false);
    // A publish that reached a relay means the signer and relays are working again: let the next
    // load's clear-on-load try once if a status is still marked as possibly live.
    setFailedClear(user.pubkey, false);
    return true;
  }, [user, nostr]);
  const [refresh, setRefresh] = useState(0);
  // A remote signer is asked to approve each status, so its changes are merged over a longer pause and
  // its expiry refresh is only worth an approval while a track plays in a visible tab.
  const remoteSigner = useRemoteSigner();
  const coalesceMs = remoteSigner ? REMOTE_STATUS_COALESCE_MS : LOCAL_STATUS_COALESCE_MS;
  const playingNow = enabled && !!current && isPlaying && !videoActive && !stream;
  const playingRef = useRef(playingNow);
  playingRef.current = playingNow;

  useEffect(() => {
    if (!enabled || !user) return;
    // A track's status expires when it ends. Long tracks, live video, and a status whose length is
    // unknown are republished so their window is extended while playback continues.
    const timer = window.setInterval(() => {
      if (remoteSigner && (!playingRef.current || document.visibilityState !== 'visible')) return;
      setRefresh(value => value + 1);
    }, 25 * 60 * 1000);
    // A remote signer's refresh was skipped while the tab was hidden. Returning to a track that is still
    // playing renews the window once, so a status does not lapse behind a backgrounded tab.
    const onVisible = () => {
      if (remoteSigner && playingRef.current && document.visibilityState === 'visible') setRefresh(value => value + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, user, remoteSigner]);

  useEffect(() => {
    const clearStatus = async () => {
      const publishResult = (result: ListeningStatusClearResult) => window.dispatchEvent(new CustomEvent(LISTENING_STATUS_CLEAR_RESULT_EVENT, { detail: result }));
      if (user) last.current = `${user.pubkey}:off`;
      if (!user) {
        publishResult({ state: 'failed', message: 'Log in with the same account to publish a status-clearing update.' });
        return;
      }
      const sequenceAtStart = ++sequence.current;
      try {
        const published = await publishStatus('', [['d', 'music']], sequenceAtStart);
        if (published) setPendingClear(user.pubkey, false);
        publishResult({ state: published ? 'published' : 'superseded' });
      } catch (error) {
        console.warn('Could not clear listening status after privacy change', error);
        // An explicit clear that failed is still remembered, so a later load does not repeat it automatically.
        setFailedClear(user.pubkey, true);
        if (sequenceAtStart !== sequence.current) {
          publishResult({ state: 'superseded' });
          return;
        }
        publishResult({ state: 'failed', message: error instanceof Error ? error.message : 'The clearing update could not be published.' });
      }
    };
    window.addEventListener(CLEAR_LISTENING_STATUS_EVENT, clearStatus);
    return () => window.removeEventListener(CLEAR_LISTENING_STATUS_EVENT, clearStatus);
  }, [user, publishStatus]);

  // A status left by an earlier session is cleared on load, unless a track or video is live now.
  // A clear that already failed is not repeated on every load: that only re-signed for nothing.
  useEffect(() => {
    if (!user || !hasPendingClear(user.pubkey) || hasFailedClear(user.pubkey)) return;
    if (enabled && (current && isPlaying && !isLocalTrack(current) || stream)) return;
    const pubkey = user.pubkey;
    const sequenceAtStart = ++sequence.current;
    void publishStatus('', [['d', 'music']], sequenceAtStart).then(
      (published) => {
        // A superseded clear is handled by the status update that replaced it.
        if (published) setPendingClear(pubkey, false);
      },
      (error: unknown) => {
        setFailedClear(pubkey, true);
        console.warn('Could not clear a listening status left from an earlier session', error);
      },
    );
    // Runs once per account on load; playback changes are handled by the sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.pubkey]);

  useEffect(() => {
    if (!user) { last.current = ''; return; }
    const embed = stream && (stream.format === 'odysee' || stream.format !== 'n94' && classifyStreamPlayback(stream.url).type === 'embed');
    const videoStatus = enabled && stream && (embed || playback === 'playing') ? stream : null;
    // Local files have no public URL or Nostr event, so there is nothing friends could open.
    const track = enabled && !videoActive && !stream && current && isPlaying && !isLocalTrack(current) ? current : null;
    const active = !!videoStatus || !!track;
    const state = videoStatus ? `${user.pubkey}:video:${videoStatus.id}:${refresh}` : track ? `${user.pubkey}:audio:${track.id}:${refresh}` : `${user.pubkey}:off`;
    if (!active && !last.current) return;
    if (last.current === state) return;
    const seq = ++sequence.current;
    let started = false;
    let finished = false;
    const publish = async () => {
      last.current = state;
      started = true;
      try {
        const tags: string[][] = [['d', 'music']];
        let content = '';
        if (videoStatus) {
          if (videoStatus.format === 'odysee') {
            content = `Odysee video open — ${videoStatus.creator} — ${videoStatus.title}`;
            tags.push(['r', `https://odysee.com/${encodeURIComponent(videoStatus.name)}:${videoStatus.claimId}`]);
          } else {
            content = `${embed ? 'TuneStr video open' : 'TuneStr'} — ${videoStatus.title}`;
            if (videoStatus.event?.id) tags.push(['e', videoStatus.event.id]);
          }
          // Embedded video and live streams have no known end, so allow for a missed refresh
          // without leaving a permanent stale status.
          tags.push(['expiration', String(Math.floor(Date.now() / 1000) + VIDEO_STATUS_SECONDS)]);
        } else if (track) {
          content = [track.artist, track.title].filter(Boolean).join(' — ');
          // NIP-38: a music status should expire when the track stops playing. Anything longer keeps
          // showing the person as listening after they paused, closed the tab, or walked away.
          const length = Number.isFinite(duration) && duration > 0 ? duration : track.duration;
          const seconds = musicStatusSeconds(length, progressRef.current);
          tags.push(['expiration', String(Math.floor(Date.now() / 1000 + seconds))]);
          // Reference the track so a friend's link opens it instead of guessing from text.
          // The addressable coordinate outlives event replacement, so send it whenever it is known.
          const eventKind = track.event?.kind ?? track.eventKind;
          const eventPubkey = track.event?.pubkey ?? track.pubkey;
          const identifier = track.event?.tags.find(([name]) => name === 'd')?.[1] ?? track.addressableId;
          if (eventKind && eventKind >= 30000 && eventKind < 40000 && /^[0-9a-f]{64}$/i.test(eventPubkey ?? '') && identifier) {
            tags.push(['a', `${eventKind}:${eventPubkey.toLowerCase()}:${identifier}`]);
          }
          if (track.event?.id) tags.push(['e', track.event.id]);
          else if (track.source === 'wavlake' && track.id.startsWith('wavlake:')) tags.push(['r', `https://wavlake.com/track/${track.id.slice(8)}`]);
          else if (track.source === 'podcast-index' && track.kind === 'music') {
            // Tuniverse tracks are Podcast Index episodes; share the episode endpoint so friends can open the track.
            const episodeId = track.podcastIndexEpisodeId ?? Number(/^podcast-index:episode:id:(\d{1,12})$/.exec(track.id)?.[1]);
            if (Number.isSafeInteger(episodeId) && episodeId > 0) tags.push(['r', `https://api.podcastindex.org/api/1.0/episodes/byid?id=${episodeId}`]);
          } else if (track.source === 'radio-browser') {
            // Radio Browser identifies a station by UUID; the station endpoint resolves back to it.
            const stationId = /^radio-browser:([\da-f-]{36})$/i.exec(track.id)?.[1];
            if (stationId) tags.push(['r', `https://de1.api.radio-browser.info/json/stations/byuuid/${stationId.toLowerCase()}`]);
          }
          // Publish the playable audio URL too. A friend's link then still opens the same recording
          // when the referenced event has been pruned or a restored track has no event at all.
          // `audio` marks the playable file for Ostrify; `r` is the standard reference other clients read.
          // Always send it, even alongside a catalog or event reference, so the link can still play
          // when the catalog or relay that holds the reference does not answer.
          const audioUrl = sanitizeUrl(track.url);
          if (audioUrl) tags.push(['audio', audioUrl]);
          // A packed copy of the track (artwork, album, artist keys, duration) lets a friend's link show
          // the full track even when the catalog or relay that holds it cannot be reached.
          const packed = encodeAudioDetailFallback({ ...track, eventKind });
          if (packed && packed.length <= 4000) tags.push(['fallback', packed]);
        }
        await publishStatus(content, tags, seq);
      } catch (error) {
        console.warn('Could not update listening status', error);
        // Do not repeatedly prompt a signer after a rejection or failed publish.
        // The next playback change or periodic refresh will try again.
      } finally {
        finished = true;
      }
    };
    // Coalesce rapid play/pause and track skips before asking the signer. A remote signer waits longer,
    // so a burst of skips is one approval. A privacy-triggered clear uses the separate immediate path above.
    const timer = window.setTimeout(() => void publish(), active ? coalesceMs.active : coalesceMs.inactive);
    return () => {
      window.clearTimeout(timer);
      if (!finished && sequence.current === seq) {
        sequence.current++;
        // A pending signer response must not publish an obsolete status. If the
        // effect runs again for the same state, let it schedule a fresh update.
        if (started && last.current === state) last.current = '';
      }
    };
  }, [current, isPlaying, duration, videoActive, stream, playback, refresh, enabled, user, publishStatus, coalesceMs]);
  return null;
}
