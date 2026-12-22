import { createContext } from "react";
import type { LivePlaybackState } from "@/lib/deviceLive";
import type { Track } from "@/lib/music";

export type RepeatMode = "off" | "all" | "one";
export type SleepTimer = { type: "deadline"; endsAt: number } | { type: "chapter" } | null;

export interface PlayerState {
  /** The current playback queue. */
  queue: Track[];
  /** Tracks that have actually started playing, newest first. */
  history: Track[];
  /** Serialized listening history for device-to-device sync. */
  getDeviceHistory: () => unknown[];
  /** Merge listening history received from another paired browser. */
  mergeDeviceHistory: (entries: unknown[]) => void;
  /** Index of the current track within the queue, or -1. */
  index: number;
  /** The currently loaded track, if any. */
  current: Track | undefined;
  isPlaying: boolean;
  /** Audio playback is suspended while a video player is open. */
  videoActive: boolean;
  setVideoActive: (active: boolean) => void;
  /** An audio playback request was blocked or failed. */
  playbackError?: string;
  /** The existing playback element, for read-only synchronisation with optional visualisations. */
  getPlaybackElement: () => HTMLAudioElement | null;
  /** Current playback position in seconds. */
  progress: number;
  /** Duration of current track in seconds. */
  duration: number;
  volume: number;
  muted: boolean;
  /** Browser-local, best-effort music loudness leveling. */
  loudnessNormalization: boolean;
  setLoudnessNormalization: (enabled: boolean) => void;
  /** Browser-local music track fade preference. */
  trackFades: boolean;
  setTrackFades: (enabled: boolean) => void;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Smart Shuffle mixes recommended tracks into the upcoming queue (marked ✨). */
  smartShuffle: boolean;
  /** Queue positions holding a Smart Shuffle recommendation (not chosen by the listener). */
  recommendedQueueIndexes: ReadonlySet<number>;
  /** Why each recommendation was chosen, keyed by queue key (track id and url). Session only. */
  recommendationReasons: ReadonlyMap<string, string>;
  /** Save a recommended track to Liked Songs. */
  setSmartShuffle: (enabled: boolean) => void;
  /** "Not for me": skip one Smart Shuffle recommendation. Other tracks are unaffected. */
  dismissRecommendation: (queueIndex: number) => void;
  /** Browser-local audiobook speed; other audio always plays at normal speed. */
  audiobookSpeed: number;
  setAudiobookSpeed: (speed: number) => void;
  sleepTimer: SleepTimer;
  setSleepTimer: (minutes: number | "chapter" | null) => void;

  /** Replace the queue and start at a given index. */
  playQueue: (tracks: Track[], startIndex?: number) => void;
  /**
   * Load a queue at a track and position, paused unless `autoplay` is set. Used by synced rooms, so a
   * member can join partway through the host's track. Follows the same path as restoring a saved session.
   */
  cueQueue: (tracks: Track[], startIndex: number, positionSeconds: number, autoplay: boolean) => void;
  /**
   * Apply playback state sent by another of this account's browsers (live device sync). Play, pause,
   * seek and queue edits take effect immediately. Keeps the loaded audio when the track has not changed,
   * so a pause on one browser does not restart the track on the other.
   * Returns false when the state was ignored (a party-room video is playing here), true otherwise.
   */
  applyLiveState: (state: LivePlaybackState) => boolean;
  /** Apply shared player preferences received from another paired browser without local-only side effects. */
  applyRemotePreferences: (prefs: {
    volume?: number;
    loudnessNormalization?: boolean;
    trackFades?: boolean;
    smartShuffle?: boolean;
    audiobookSpeed?: number;
  }) => void;
  /** Tune in without discarding the existing queue. */
  playStation: (station: Track) => void;
  /** Play a track immediately, inserting it after the current track without discarding the queue. */
  playTrack: (track: Track) => void;
  /** Add tracks to the end of the queue. */
  addToQueue: (tracks: Track[]) => void;
  /** Insert tracks immediately after the current track. */
  playNext: (tracks: Track[]) => void;
  /** Remove a track from a queue position. */
  removeQueueItem: (queueIndex: number) => void;
  /** Remove all upcoming tracks while preserving the currently playing track. */
  clearUpcomingQueue: () => void;
  /** Move an upcoming queue item to another position. */
  moveQueueItem: (fromIndex: number, toIndex: number) => void;
  /** Randomly reorder all upcoming tracks. The current track and played items stay in place. */
  shuffleUpcomingQueue: () => void;
  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleShuffleSmart: () => void;
  cycleRepeat: () => void;
}

export const PlayerContext = createContext<PlayerState | undefined>(undefined);
