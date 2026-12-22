import {
  PAIRING_TOKEN_TTL_MS,
  PAIRING_TOKEN_VERSION,
  createPairingSecret,
  decodePairingToken,
  encodePairingToken,
  isPairingTokenExpired,
  isValidDeviceId,
  isValidPairingSecret,
  pairingRoomId,
  sanitizeDeviceName,
  type PairingTokenPayload,
} from "@/lib/deviceSignalProtocol";

/** A successfully linked browser. The pairing secret is local to this browser and never sent to Nostr. */
export interface DevicePairing {
  secret: string;
  peerDeviceId: string;
  peerName?: string;
  pairedAt: number;
  roomId: string;
}

export interface PairingInvite {
  secret: string;
  token: string;
  url: string;
  expiresAt: number;
  roomId: string;
}

const PAIRINGS_PREFIX = "ostrify-device-pairings-v2:";

export function pairingsStorageKey(owner: string): string {
  return `${PAIRINGS_PREFIX}${owner}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePairing(value: unknown): DevicePairing | undefined {
  if (!isRecord(value)) return undefined;
  if (!isValidPairingSecret(value.secret)) return undefined;
  if (!isValidDeviceId(value.peerDeviceId)) return undefined;
  if (typeof value.pairedAt !== "number" || !Number.isFinite(value.pairedAt)) return undefined;
  const peerName = sanitizeDeviceName(value.peerName);
  return {
    secret: value.secret,
    peerDeviceId: value.peerDeviceId,
    ...(peerName ? { peerName } : {}),
    pairedAt: value.pairedAt,
    roomId: pairingRoomId(value.secret),
  };
}

export function readPairings(owner: string | undefined): DevicePairing[] {
  if (!owner) return [];
  try {
    const raw = localStorage.getItem(pairingsStorageKey(owner));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap(item => {
      const pairing = parsePairing(item);
      return pairing ? [pairing] : [];
    });
  } catch {
    return [];
  }
}

function writePairings(owner: string, pairings: DevicePairing[]): void {
  try {
    if (pairings.length === 0) localStorage.removeItem(pairingsStorageKey(owner));
    else localStorage.setItem(pairingsStorageKey(owner), JSON.stringify(pairings));
  } catch {
    // Storage is unavailable, so the pairing lasts for this session only.
  }
}

/** Remember a successful pairing, replacing an older pairing to the same browser. */
export function savePairing(owner: string, pairing: Omit<DevicePairing, "roomId">): DevicePairing[] {
  const validated = parsePairing(pairing);
  if (!validated) return readPairings(owner);
  const next = readPairings(owner).filter(existing =>
    existing.secret !== validated.secret && existing.peerDeviceId !== validated.peerDeviceId,
  );
  next.unshift(validated);
  writePairings(owner, next);
  return next;
}

export function removePairing(owner: string, secret: string): DevicePairing[] {
  const next = readPairings(owner).filter(existing => existing.secret !== secret);
  writePairings(owner, next);
  return next;
}

export function clearPairings(owner: string): void {
  writePairings(owner, []);
}

export function hasPairing(owner: string | undefined, secret: string): boolean {
  return readPairings(owner).some(pairing => pairing.secret === secret);
}

export function createPairingPayload(options: {
  owner: string;
  deviceId: string;
  deviceName?: string;
  now?: number;
  secret?: string;
  ttlMs?: number;
}): PairingTokenPayload {
  const now = options.now ?? Date.now();
  const name = sanitizeDeviceName(options.deviceName);
  return {
    v: PAIRING_TOKEN_VERSION,
    s: options.secret ?? createPairingSecret(),
    p: options.owner,
    d: options.deviceId,
    ...(name ? { n: name } : {}),
    e: now + (options.ttlMs ?? PAIRING_TOKEN_TTL_MS),
  };
}

export function createPairingInvite(options: {
  owner: string;
  deviceId: string;
  deviceName?: string;
  origin?: string;
  now?: number;
  secret?: string;
}): PairingInvite {
  const payload = createPairingPayload(options);
  const token = encodePairingToken(payload);
  const origin = options.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  return {
    secret: payload.s,
    token,
    url: `${origin}/pair#${token}`,
    expiresAt: payload.e,
    roomId: pairingRoomId(payload.s),
  };
}

/** Pull the token out of a pairing link, its hash fragment, or a copied token code. */
export function pairingTokenFromInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  const hashAt = trimmed.indexOf("#");
  if (hashAt >= 0) {
    const fragment = trimmed.slice(hashAt + 1).trim();
    return fragment.startsWith("pair=") ? fragment.slice("pair=".length) : fragment;
  }
  if (trimmed.startsWith("pair=")) return trimmed.slice("pair=".length);
  return trimmed;
}

export function parsePairingToken(token: string, now = Date.now()): PairingTokenPayload | undefined {
  const payload = decodePairingToken(token);
  if (!payload || isPairingTokenExpired(payload, now)) return undefined;
  return payload;
}

export function pairingTokenFromLocationHash(hash: string): string {
  return hash.startsWith("#") ? hash.slice(1) : hash;
}
