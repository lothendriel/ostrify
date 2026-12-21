import { bech32 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export interface Bolt11FixtureOptions {
  /** Human-readable part, e.g. `lnbc2500n`. Defaults to 250 sats. */
  hrp?: string;
  timestamp?: number;
  paymentHash?: string;
  description?: string;
  descriptionHash?: string;
  payee?: string;
  /** Expiry in seconds. Omitted means BOLT11's 3600 s default. */
  expiry?: number;
}

export function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function intToWords(value: number, length: number): number[] {
  const words = new Array<number>(length).fill(0);
  let rest = value;
  for (let i = length - 1; i >= 0; i--) {
    words[i] = rest % 32;
    rest = Math.floor(rest / 32);
  }
  return words;
}

function bytesToWords(bytes: Uint8Array | number[]): number[] {
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  return words;
}

function taggedField(type: number, data: number[]): number[] {
  return [type, Math.floor(data.length / 32), data.length % 32, ...data];
}

/** Builds a checksum-valid BOLT11 string (with zeroed signature words) for decoder tests. */
export function buildBolt11(options: Bolt11FixtureOptions = {}): string {
  const { hrp = 'lnbc2500n', timestamp = Math.floor(Date.now() / 1000), paymentHash, description, descriptionHash, payee, expiry } = options;
  const words = intToWords(timestamp, 7);
  if (paymentHash) words.push(...taggedField(1, bytesToWords(hexToBytes(paymentHash))));
  if (expiry !== undefined) words.push(...taggedField(6, intToWords(expiry, 3)));
  if (description !== undefined) words.push(...taggedField(13, bytesToWords(new TextEncoder().encode(description))));
  if (payee) words.push(...taggedField(19, bytesToWords(hexToBytes(payee))));
  if (descriptionHash) words.push(...taggedField(23, bytesToWords(hexToBytes(descriptionHash))));
  words.push(...new Array<number>(104).fill(0));
  return bech32.encode(hrp, words, false);
}

/** Hex SHA-256 of a UTF-8 string, as BOLT11's `h` field stores it. */
export function sha256Hex(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}
