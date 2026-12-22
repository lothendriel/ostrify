import { useSyncExternalStore } from "react";

/** What this device knows about a room's live connection. Session only, never stored. */
export interface RoomSyncHealth {
  /** Relays that currently hold an open live subscription for this room. */
  relaysOpen: number;
  /** When a live update last arrived (member), in milliseconds. */
  lastReceivedAt?: number;
  /** When a live update was last sent (host), in milliseconds. */
  lastSentAt?: number;
  /** How many relays accepted the last live send. */
  lastSentAccepted?: number;
  /** True while this browser's encrypted Worker room channel is connected. */
  workerLive?: boolean;
}

const EMPTY: RoomSyncHealth = { relaysOpen: 0 };
const health = new Map<string, RoomSyncHealth>();
const listeners = new Set<() => void>();

/** Merge new facts about a room's connection and tell any open screen to re-read them. */
export function updateRoomSync(roomId: string, patch: Partial<RoomSyncHealth>): void {
  health.set(roomId, { ...(health.get(roomId) ?? EMPTY), ...patch });
  for (const listener of listeners) listener();
}

/** The current facts about a room's connection. */
export function useRoomSync(roomId: string): RoomSyncHealth {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => health.get(roomId) ?? EMPTY,
  );
}
