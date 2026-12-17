import { useNostrLogin } from "@nostrify/react/login";

/**
 * How often a remote signer's account sends its room heartbeats (presence and playback), and the
 * shared beat the host's sharing timer runs on. One constant, so presence and playback share one schedule.
 */
export const REMOTE_SIGNER_BEAT_MS = 5 * 60_000;

/**
 * Whether a login type is a remote signer (a NIP-46 "bunker", such as Amber on Android). A remote
 * signer may ask its owner to approve every signature, so each event it signs costs the owner a
 * prompt. Local keys and browser extensions sign without asking, and keep the shorter timings.
 */
export function isRemoteSignerLogin(type: string | undefined): boolean {
  return type === "bunker";
}

/**
 * Whether the signed-in account signs through a remote signer. Reads the same account that
 * useCurrentUser reads (the first login), so timings always match the signer that does the work.
 */
export function useRemoteSigner(): boolean {
  return isRemoteSignerLogin(useNostrLogin().logins[0]?.type);
}
