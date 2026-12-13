import { useCallback, useEffect, useRef, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlayer } from '@/hooks/usePlayer';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import { classifyStreamPlayback, sanitizeUrl } from '@/lib/sanitize';
import { encodeAudioDetailFallback } from '@/lib/audioDetail';
import { CLEAR_LISTENING_STATUS_EVENT, LISTENING_STATUS_CLEAR_RESULT_EVENT, useListeningSharing, type ListeningStatusClearResult } from '@/hooks/useListeningSharing';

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

/** Publish public NIP-38 music statuses when sharing is enabled, clearing on pause/disable. */
export function ListeningStatusSync() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { current, isPlaying, duration, videoActive } = usePlayer();
  const { stream, playback } = useTunestrPlayer();
  const { enabled } = useListeningSharing();
  const sharingEnabledRef = useRef(enabled);
  sharingEnabledRef.current = enabled;
  const last = useRef('');
  const sequence = useRef(0);
  const lastPublishedAt = useRef(0);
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
    lastPublishedAt.current = createdAt;
    await nostr.event(signed, { signal: AbortSignal.timeout(5000) });
    if (!content) setPendingClear(user.pubkey, false);
    return true;
  }, [user, nostr]);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!enabled || !user) return;
    // Statuses have a generous expiration; refresh only when it is needed.
    const timer = window.setInterval(() => setRefresh(value => value + 1), 25 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [enabled, user]);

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
  useEffect(() => {
    if (!user || !hasPendingClear(user.pubkey)) return;
    if (enabled && (current && isPlaying || stream)) return;
    const pubkey = user.pubkey;
    const sequenceAtStart = ++sequence.current;
    void publishStatus('', [['d', 'music']], sequenceAtStart).then(
      () => setPendingClear(pubkey, false),
      (error: unknown) => console.warn('Could not clear a listening status left from an earlier session', error),
    );
    // Runs once per account on load; playback changes are handled by the sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.pubkey]);

  useEffect(() => {
    if (!user) { last.current = ''; return; }
    const embed = stream && (stream.format === 'odysee' || stream.format !== 'n94' && classifyStreamPlayback(stream.url).type === 'embed');
    const videoStatus = enabled && stream && (embed || playback === 'playing') ? stream : null;
    const track = enabled && !videoActive && !stream && current && isPlaying ? current : null;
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
          // Allow for a missed refresh without leaving a permanent stale status.
          tags.push(['expiration', String(Math.floor(Date.now() / 1000) + 35 * 60)]);
        } else if (track) {
          content = [track.artist, track.title].filter(Boolean).join(' — ');
          const seconds = Math.max(35 * 60, Math.min(14400, Number.isFinite(duration) && duration > 0 ? duration : track.duration || 3600));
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
    // Coalesce rapid play/pause and track skips before asking the signer. A
    // privacy-triggered clear uses the separate immediate path above.
    const timer = window.setTimeout(() => void publish(), active ? 3000 : 1500);
    return () => {
      window.clearTimeout(timer);
      if (!finished && sequence.current === seq) {
        sequence.current++;
        // A pending signer response must not publish an obsolete status. If the
        // effect runs again for the same state, let it schedule a fresh update.
        if (started && last.current === state) last.current = '';
      }
    };
  }, [current, isPlaying, duration, videoActive, stream, playback, refresh, enabled, user, publishStatus]);
  return null;
}
