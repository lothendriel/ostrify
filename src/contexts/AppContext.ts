import { createContext } from "react";
import type { ColorTheme } from "@/lib/colorThemes";

export type Theme = "dark" | "light" | "system";

/** Per-permission local switches for the user's NIP-65 relays. */
export interface UserRelayExclusions {
  /** Public key whose relay URLs these switches apply to. */
  pubkey: string;
  /** Relays Ostrify must not read from: queries, outbox lookups, and friend status checks. */
  read: string[];
  /** Relays Ostrify must not publish to. */
  write: string[];
}

export interface RelayMetadata {
  /** List of relays with read/write permissions */
  relays: { url: string; read: boolean; write: boolean }[];
  /** Unix timestamp of when the relay list was last updated */
  updatedAt: number;
  /** ID of the cached signed NIP-65 event, when known. */
  eventId?: string;
  /** Author of the published NIP-65 list this copy was read from, when it came from Nostr. */
  pubkey?: string;
  /**
   * The list holds edits made on this device that have not been published. A background read from
   * Nostr must not replace it; the NIP-65 settings offer to publish it or to load the published list.
   * Only the account's NIP-65 list uses this.
   */
  isLocal?: boolean;
}

/** Blossom server list metadata (BUD-03 / kind 10063), mirroring RelayMetadata for parity. */
export interface BlossomServerMetadata {
  /** Ordered list of Blossom server URLs (most trusted/reliable first per BUD-03). */
  servers: string[];
  /** Unix timestamp of the latest saved local or published change. */
  updatedAt: number;
  /** Signed revision and author, when this list came from Nostr. */
  eventId?: string;
  pubkey?: string;
  /** Unsynced edits must not be overwritten by background relay reads. */
  isLocal?: boolean;
}

export interface AppConfig {
  /** Current theme */
  theme: Theme;
  /** Color palette chosen in Settings. Defaults to the Ostrify look. */
  colorTheme?: ColorTheme;
  /**
   * When true, the chosen color palette replaces any seasonal look that is
   * scheduled for the current month. Unchecked by default.
   */
  overrideSeasonalTheme?: boolean;
  /** Holiday themes this account has purchased, cached locally and synced privately over Nostr. */
  ownedHolidayThemes?: string[];
  /** Effective relay set used by Ostrify's relay pool and features. */
  relayMetadata: RelayMetadata;
  /** Relay choices managed in Ostrify settings, stored locally and never synced to NIP-65. */
  appRelayMetadata: RelayMetadata;
  /** User's NIP-65 relay list, cached locally after being fetched from Nostr. */
  userRelayMetadata: RelayMetadata;
  /** Public key owning the cached user relay list. */
  userRelayPubkey: string;
  /** Whether to include the user's NIP-65 read relays for broader Ostrify discovery. */
  includeUserRelays: boolean;
  /** NIP-65 relays locally switched off for reading or writing. This never edits the published NIP-65 list. */
  excludedUserRelays: UserRelayExclusions;
  /** User's kind 10063 Blossom server list. */
  blossomServerMetadata: BlossomServerMetadata;
  /**
   * When true, the app's default Blossom servers are merged with the user's
   * servers (deduped). When false, only the user's servers are used.
   */
  useAppBlossomServers: boolean;
  /** Preferred upload server on this device, independent of the published list. */
  primaryBlossomServer?: string;
  /**
   * When true, Liked Songs offers to publish public reactions for likes made before liking published
   * reactions. Off by default, so nothing offers to publish anything the listener has not asked for.
   */
  likeReactionBackfill?: boolean;
}

export interface AppContextType {
  /** Current application configuration */
  config: AppConfig;
  /** Update configuration using a callback that receives current config and returns new config */
  updateConfig: (updater: (currentConfig: Partial<AppConfig>) => Partial<AppConfig>) => void;
}

export const AppContext = createContext<AppContextType | undefined>(undefined);
