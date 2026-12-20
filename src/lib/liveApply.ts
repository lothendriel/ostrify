import type { RepeatMode } from "@/contexts/PlayerContext";
import type { LivePlaybackState } from "@/lib/deviceLive";
import type { Track } from "@/lib/music";

/** How far the local audio position may differ from a remote position before seeking. */
export const LIVE_SEEK_TOLERANCE_S = 0.75;

export interface LiveAudioSnapshot {
  paused: boolean;
  currentTime: number;
  duration: number;
}

export interface LiveApplyInput {
  /** A party-room video is playing here; leave the player alone. */
  videoActive: boolean;
  remote: LivePlaybackState;
  /** The remote queue after restoreTrack, invalid entries dropped. */
  tracks: Track[];
  currentTrack: Track | undefined;
  currentIndex: number;
  shuffle: boolean;
  repeat: RepeatMode;
  audio: LiveAudioSnapshot | null;
  /** True for streams that cannot be seeked (HLS radio, radio-browser). */
  isStream: (track: Track) => boolean;
}

/** What PlayerProvider should do to match a remote live state. */
export interface LiveApplyPlan {
  /** The apply was skipped (a video is playing); change nothing. */
  ignored: boolean;
  /** Set when shuffle should change to this value. */
  shuffle?: boolean;
  /** Set when repeat should change to this value. */
  repeat?: RepeatMode;
  /** Clear the queue and stop. */
  clear?: boolean;
  /** Load a different track. */
  cue?: { index: number; position: number; playing: boolean };
  /** Update the queue and current slot without reloading audio. */
  commit?: { index: number };
  /** Seek the loaded audio to this position (seconds). */
  seekTo?: number;
  /** Toggle play/pause to match the remote play state. */
  togglePlay?: boolean;
}

/**
 * Decide how to apply a remote live state to the running player.
 *
 * Same track and slot: keep the loaded audio, seek only when the position differs noticeably, and
 * toggle play when the play state differs. Same track in another slot: keep the audio, move the
 * queue, then seek and toggle. A different track loads through cueQueue. Streams never seek.
 */
export function planLiveApply(input: LiveApplyInput): LiveApplyPlan {
  const { videoActive, remote, tracks, currentTrack, currentIndex, audio } = input;
  if (videoActive) return { ignored: true };

  const plan: LiveApplyPlan = { ignored: false };
  if (input.shuffle !== remote.shuffle) plan.shuffle = remote.shuffle;
  if (input.repeat !== remote.repeat) plan.repeat = remote.repeat;

  if (tracks.length === 0) {
    // The other browser cleared its queue: stop here too.
    plan.clear = true;
    return plan;
  }

  const index = Math.max(0, Math.min(Math.floor(remote.index), tracks.length - 1));
  const target = tracks[index];
  const position = Number.isFinite(remote.position) ? Math.max(0, remote.position) : 0;
  const sameTrack = currentTrack?.id === target.id && currentTrack.url === target.url;
  const stream = input.isStream(target);

  if (!sameTrack || currentIndex !== index) {
    if (sameTrack) {
      plan.commit = { index };
      if (audio) {
        if (!stream) plan.seekTo = position;
        if (remote.playing === audio.paused) plan.togglePlay = true;
      }
      return plan;
    }
    plan.cue = { index, position, playing: remote.playing };
    return plan;
  }

  plan.commit = { index };
  if (!audio) return plan;
  if (!stream) {
    const limit = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Infinity;
    const clamped = Math.min(position, limit);
    const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    if (Math.abs(currentTime - clamped) > LIVE_SEEK_TOLERANCE_S) plan.seekTo = clamped;
  }
  if (remote.playing === audio.paused) plan.togglePlay = true;
  return plan;
}
