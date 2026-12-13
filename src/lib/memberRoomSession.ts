import { useMemo, useSyncExternalStore } from "react";

/**
 * The room a member is following. Following stays on while they use the rest of Ostrify, so playback
 * and the room's queue keep arriving after they leave the room page. It ends when they stop it, or
 * after the session limit.
 */
export interface MemberRoomSession {
  roomId: string;
  host: string;
  title: string;
  /** Unix milliseconds when following started. */
  startedAt: number;
}

/** Following stops on its own after this long, so a forgotten session does not run indefinitely. */
export const MEMBER_SESSION_LIMIT_MS = 8 * 60 * 60 * 1000;

const SESSION_EVENT = "ostrify-member-room-session";

function sessionKey(pubkey: string) {
  return `ostrify-member-room-session-v1:${pubkey}`;
}

function readRaw(pubkey: string): string {
  try {
    return localStorage.getItem(sessionKey(pubkey)) ?? "";
  } catch {
    return "";
  }
}

function parseSession(raw: string): MemberRoomSession | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<MemberRoomSession>;
    if (typeof value.roomId !== "string" || !/^[0-9a-f]{24}$/.test(value.roomId)) return undefined;
    if (typeof value.host !== "string" || !/^[0-9a-f]{64}$/.test(value.host)) return undefined;
    if (typeof value.startedAt !== "number" || !Number.isFinite(value.startedAt)) return undefined;
    return {
      roomId: value.roomId,
      host: value.host,
      title: typeof value.title === "string" ? value.title.slice(0, 200) : "",
      startedAt: value.startedAt,
    };
  } catch {
    return undefined;
  }
}

/** The room this account is following on this device, read without subscribing to changes. */
export function readMemberRoomSession(pubkey: string): MemberRoomSession | undefined {
  const session = parseSession(readRaw(pubkey));
  if (!session || Date.now() - session.startedAt > MEMBER_SESSION_LIMIT_MS) return undefined;
  return session;
}

/** Follow a room, or stop following when `session` is undefined. Replaces any session already running. */
export function setMemberRoomSession(pubkey: string, session: MemberRoomSession | undefined): void {
  try {
    if (session) localStorage.setItem(sessionKey(pubkey), JSON.stringify(session));
    else localStorage.removeItem(sessionKey(pubkey));
  } catch {
    // Storage unavailable: following only lasts while the room page is open.
  }
  window.dispatchEvent(new Event(SESSION_EVENT));
}

/** The room this account is following, or undefined when not following or the session has expired. */
export function useMemberRoomSession(pubkey: string | undefined): MemberRoomSession | undefined {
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
    if (!session || Date.now() - session.startedAt > MEMBER_SESSION_LIMIT_MS) return undefined;
    return session;
  }, [raw]);
}
