import { useMemo, useSyncExternalStore } from "react";

/**
 * The room this host is sharing playback and queue for. Sharing continues while the host uses other
 * parts of Ostrify, until they stop it, close the room, or the session is older than the limit below.
 */
export interface HostRoomSession {
  roomId: string;
  title: string;
  /** Unix milliseconds when sharing started. */
  startedAt: number;
}

/** Sharing stops on its own after this long, so a forgotten session does not run indefinitely. */
export const HOST_SESSION_LIMIT_MS = 8 * 60 * 60 * 1000;

const SESSION_EVENT = "ostrify-host-room-session";

function sessionKey(pubkey: string) {
  return `ostrify-host-room-session-v1:${pubkey}`;
}

function readRaw(pubkey: string): string {
  try {
    return localStorage.getItem(sessionKey(pubkey)) ?? "";
  } catch {
    return "";
  }
}

function parseSession(raw: string): HostRoomSession | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<HostRoomSession>;
    if (typeof value.roomId !== "string" || !/^[0-9a-f]{24}$/.test(value.roomId)) return undefined;
    if (typeof value.startedAt !== "number" || !Number.isFinite(value.startedAt)) return undefined;
    return { roomId: value.roomId, title: typeof value.title === "string" ? value.title.slice(0, 200) : "", startedAt: value.startedAt };
  } catch {
    return undefined;
  }
}

/** Start sharing a room, or stop when `session` is undefined. Replaces any session already running. */
export function setHostRoomSession(pubkey: string, session: HostRoomSession | undefined): void {
  try {
    if (session) localStorage.setItem(sessionKey(pubkey), JSON.stringify(session));
    else localStorage.removeItem(sessionKey(pubkey));
  } catch {
    // Storage unavailable: sharing only lasts while the room page is open.
  }
  window.dispatchEvent(new Event(SESSION_EVENT));
}

/** The host's current sharing session, or undefined when sharing is off or has expired. */
export function useHostRoomSession(pubkey: string | undefined): HostRoomSession | undefined {
  const raw = useSyncExternalStore(
    listener => {
      window.addEventListener(SESSION_EVENT, listener);
      window.addEventListener("storage", listener);
      return () => {
        window.removeEventListener(SESSION_EVENT, listener);
        window.removeEventListener("storage", listener);
      };
    },
    () => (pubkey ? readRaw(pubkey) : ""),
  );
  return useMemo(() => {
    const session = parseSession(raw);
    if (!session || Date.now() - session.startedAt > HOST_SESSION_LIMIT_MS) return undefined;
    return session;
  }, [raw]);
}
