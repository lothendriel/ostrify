import type { NostrEvent } from "@nostrify/nostrify";
import type { Track } from "./music";
import { decodeBolt11 } from "./bolt11";

/**
 * Publisher-facing stats derived from public relay data only.
 *
 * Everything here reads events that relays already hold and that anyone can see: reactions
 * (kind 7), zap receipts (kind 9735), and the artist's own published audio. Nothing about a
 * listener is collected, stored, or published, and nothing here is a play count — see
 * `listeningAnalytics.ts` for why personal listening stays in the browser.
 */

export const REACTION_KIND = 7;
export const ZAP_RECEIPT_KIND = 9735;

/** How many of an artist's tracks the dashboard checks for engagement. Bounded for relay cost. */
export const MAX_ENGAGEMENT_TRACKS = 50;

export interface TrackEngagement {
  reactions: number;
  zaps: number;
  sats: number;
}

export const EMPTY_ENGAGEMENT: TrackEngagement = { reactions: 0, zaps: 0, sats: 0 };

export interface EngagementTotals {
  reactions: number;
  zaps: number;
  sats: number;
  /** Zaps and sats that point at one of the checked tracks. */
  trackZaps: number;
  trackSats: number;
  /** Tracks with at least one reaction or zap. */
  engagedTracks: number;
  /** Tracks with at least one reaction. */
  reactedTracks: number;
  /** Zaps to this pubkey that do not point at one of the checked tracks (profile, notes, older tracks). */
  offTrackZaps: number;
  offTrackSats: number;
  /** Distinct zap senders, when receipts carry a readable zap request. */
  zappers: number;
}

export interface ArtistEngagement extends EngagementTotals {
  /** Engagement keyed by the engaged track's Nostr event id. */
  byEventId: Record<string, TrackEngagement>;
}

function firstTag(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tagName]) => tagName === name)?.[1];
}

/**
 * The amount a zap receipt represents, in millisatoshis.
 *
 * NIP-57 defines the `amount` tag as millisatoshis, so it wins when present. Receipts that omit it
 * still carry the invoice, which encodes the paid amount exactly. A receipt that resolves to
 * neither is counted as a zap with an unknown amount rather than silently dropped.
 */
export function zapReceiptMsat(event: NostrEvent): number {
  const amount = Number(firstTag(event, "amount"));
  if (Number.isFinite(amount) && amount > 0) return Math.floor(amount);

  const invoice = firstTag(event, "bolt11");
  if (invoice) {
    try {
      const decoded = decodeBolt11(invoice);
      if (decoded.amountMsat !== null && decoded.amountMsat > 0) return decoded.amountMsat;
    } catch {
      // A malformed or non-BOLT11 tag is not an error the dashboard should surface.
    }
  }
  return 0;
}

/**
 * The sender of a zap, from the signed zap request stored in the receipt's `description` tag.
 * The receipt itself is signed by the wallet service, so its own pubkey identifies the service.
 */
export function zapSenderPubkey(event: NostrEvent): string | undefined {
  const description = firstTag(event, "description");
  if (!description) return undefined;
  try {
    const parsed: unknown = JSON.parse(description);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const pubkey = (parsed as { pubkey?: unknown }).pubkey;
    return typeof pubkey === "string" && /^[0-9a-f]{64}$/i.test(pubkey) ? pubkey.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What counts as pointing at one of an artist's tracks.
 *
 * Addressable audio (kind 36787 and the other `3xxxx` music kinds) is referenced two ways: reactions
 * and zaps can carry the event id of the version that existed when they were sent, or the `a` address
 * `kind:pubkey:d` that survives republishing. Both map back to the track's current event id, otherwise
 * every zap sent before a track was republished would look unrelated to it.
 */
export interface EngagementTargets {
  /** Event ids of the current version of each checked track. */
  eventIds: Set<string>;
  /** Lowercase address coordinates mapped to the current event id. */
  coordinates: Map<string, string>;
}

/** `kind:pubkey:d` for an addressable audio event, or undefined for regular/unknown events. */
export function trackCoordinate(track: Track): string | undefined {
  const event = track.event;
  if (!event || event.kind < 30000 || event.kind >= 40000) return undefined;
  const identifier = event.tags.find(([name]) => name === "d")?.[1];
  return identifier === undefined ? undefined : `${event.kind}:${event.pubkey}:${identifier}`;
}

export function engagementTargets(tracks: Track[]): EngagementTargets {
  const eventIds = new Set<string>();
  const coordinates = new Map<string, string>();
  for (const track of tracks) {
    const id = engagementEventId(track);
    if (!id) continue;
    eventIds.add(id);
    const coordinate = trackCoordinate(track);
    if (coordinate) coordinates.set(coordinate.toLowerCase(), id);
  }
  return { eventIds, coordinates };
}

/**
 * Aggregate reactions and zaps that point at an artist's tracks, plus the zaps they received that
 * point somewhere else.
 *
 * Reactions are deduplicated per author and target: one person reacting twice is one reaction.
 * Zap receipts are deduplicated by their own event id, because every receipt is signed by the
 * paying wallet service rather than by the sender.
 */
export function summarizeEngagement(
  events: NostrEvent[],
  targets: EngagementTargets,
  artistPubkey: string,
): ArtistEngagement {
  const byEventId: Record<string, TrackEngagement> = {};
  const seen = new Set<string>();
  const satsMsat = new Map<string, number>();
  let reactionCount = 0;
  let zapCount = 0;
  let trackZaps = 0;
  let offTrackZaps = 0;
  let offTrackMsat = 0;
  const zappers = new Set<string>();

  for (const event of events) {
    if (seen.has(event.id)) continue;
    const eventTarget = firstTag(event, "e")?.toLowerCase();
    const addressTarget = firstTag(event, "a")?.toLowerCase();
    const target = eventTarget && targets.eventIds.has(eventTarget)
      ? eventTarget
      : addressTarget ? targets.coordinates.get(addressTarget) : undefined;
    const isTrackTarget = !!target;

    if (event.kind === REACTION_KIND) {
      const dedupe = `reaction:${event.pubkey}:${target ?? eventTarget ?? ""}`;
      if (!isTrackTarget || seen.has(dedupe)) continue;
      seen.add(dedupe);
      seen.add(event.id);
      const current = byEventId[target] ?? { ...EMPTY_ENGAGEMENT };
      current.reactions += 1;
      byEventId[target] = current;
      reactionCount += 1;
      continue;
    }

    if (event.kind !== ZAP_RECEIPT_KIND) continue;
    // A receipt counts for this artist only when it pays one of their tracks or this pubkey.
    const paysThisPubkey = !isTrackTarget && firstTag(event, "p")?.toLowerCase() === artistPubkey.toLowerCase();
    if (!isTrackTarget && !paysThisPubkey) continue;
    seen.add(event.id);

    const msat = zapReceiptMsat(event);
    const sender = zapSenderPubkey(event);
    if (sender) zappers.add(sender);
    zapCount += 1;

    if (isTrackTarget) {
      const current = byEventId[target] ?? { ...EMPTY_ENGAGEMENT };
      current.zaps += 1;
      byEventId[target] = current;
      satsMsat.set(target, (satsMsat.get(target) ?? 0) + msat);
      trackZaps += 1;
    } else {
      offTrackZaps += 1;
      offTrackMsat += msat;
    }
  }

  let trackMsat = 0;
  for (const [eventId, msat] of satsMsat) {
    trackMsat += msat;
    const engagement = byEventId[eventId];
    if (engagement) engagement.sats = Math.round(msat / 1000);
  }

  const trackSats = Math.round(trackMsat / 1000);
  const offTrackSats = Math.round(offTrackMsat / 1000);

  return {
    byEventId,
    reactions: reactionCount,
    zaps: zapCount,
    // The two halves are rounded first so the displayed total always equals what they add up to.
    sats: trackSats + offTrackSats,
    trackZaps,
    trackSats,
    engagedTracks: Object.values(byEventId).filter(item => item.reactions > 0 || item.zaps > 0).length,
    reactedTracks: Object.values(byEventId).filter(item => item.reactions > 0).length,
    offTrackZaps,
    offTrackSats,
    zappers: zappers.size,
  };
}

export interface CatalogSummary {
  total: number;
  music: number;
  podcasts: number;
  audiobooks: number;
  /** Distinct albums, grouped the same way the artist page groups them. */
  albums: number;
  /** Tracks the artist marked as hidden in Ostrify. */
  hidden: number;
}

export function summarizeCatalog(tracks: Track[]): CatalogSummary {
  const albums = new Set<string>();
  let music = 0;
  let podcasts = 0;
  let audiobooks = 0;
  let hidden = 0;

  for (const track of tracks) {
    if (track.kind === "music") music += 1;
    else if (track.kind === "podcast") podcasts += 1;
    else audiobooks += 1;

    if (track.visibility === "hidden") hidden += 1;

    const album = track.album?.trim();
    if (album) albums.add(track.albumId ? `id:${track.albumId}` : `title:${album.toLocaleLowerCase()}`);
  }

  return { total: tracks.length, music, podcasts, audiobooks, albums: albums.size, hidden };
}

/** Human labels for the event kinds Ostrify treats as audio. */
export function audioKindLabel(kind: number | undefined): string {
  switch (kind) {
    case 36787: return "Music track";
    case 31337: return "Zapstr track";
    case 32123: return "Music track";
    case 30440: return "Music track";
    case 1063: return "Audio file";
    case 54: return "Podcast episode";
    case 1: return "Audio note";
    default: return "Audio event";
  }
}

/** Static-URL tracks (Wavlake, Tuniverse, podcasts) have no Nostr event to check for engagement. */
export function engagementEventId(track: Track): string | undefined {
  const id = track.event?.id ?? "";
  return /^[0-9a-f]{64}$/i.test(id) ? id.toLowerCase() : undefined;
}
