import { z } from 'zod';
import type { BlossomServerMetadata, RelayMetadata } from '@/contexts/AppContext';
import type { RelayAuthSettings } from '@/lib/relayAuth';
import { COLOR_THEME_IDS } from '@/lib/colorThemes';

// Zod schemas for the relay and Blossom settings stored in the account's app config. They are shared by the
// app config loader and the device sync snapshot, so a copied setting is held to the same rules as a saved one.

export const RelayMetadataSchema = z.object({
  relays: z.array(z.object({
    url: z.url(),
    read: z.boolean(),
    write: z.boolean(),
  })),
  updatedAt: z.number(),
  eventId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  pubkey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  isLocal: z.boolean().optional(),
}) satisfies z.ZodType<RelayMetadata>;

export const BlossomServerMetadataSchema = z.object({
  servers: z.array(z.url()),
  updatedAt: z.number(),
  eventId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  pubkey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  isLocal: z.boolean().optional(),
}) satisfies z.ZodType<BlossomServerMetadata>;

/** Relay authentication choices (NIP-42). Stored outside the app config, but carried by the same snapshot. */
export const RelayAuthSettingsSchema = z.object({
  defaultMode: z.enum(['always', 'ask', 'never']),
  proactive: z.boolean(),
  overrides: z.record(z.string(), z.enum(['always', 'ask', 'never'])),
}) satisfies z.ZodType<RelayAuthSettings>;

export const UserRelayExclusionsSchema = z.object({
  pubkey: z.string(),
  read: z.array(z.url()),
  write: z.array(z.url()),
});

/**
 * App settings that a device sync snapshot carries. Each field is validated on its own, so one bad field
 * does not discard the rest.
 */
export const SyncedAppSettingsSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']).optional(),
  colorTheme: z.enum(COLOR_THEME_IDS).optional(),
  overrideSeasonalTheme: z.boolean().optional(),
  likeReactionBackfill: z.boolean().optional(),
  appRelayMetadata: RelayMetadataSchema.optional(),
  /** The account's NIP-65 relay list, as this browser last loaded it. */
  userRelayMetadata: RelayMetadataSchema.optional(),
  includeUserRelays: z.boolean().optional(),
  excludedUserRelays: UserRelayExclusionsSchema.optional(),
  useAppBlossomServers: z.boolean().optional(),
  primaryBlossomServer: z.url().optional(),
  blossomServerMetadata: BlossomServerMetadataSchema.optional(),
});
