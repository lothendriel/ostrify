import { z } from 'zod';
import type { BlossomServerMetadata, RelayMetadata } from '@/contexts/AppContext';
import { COLOR_THEME_IDS } from '@/lib/colorThemes';

// Zod schemas for the relay and Blossom settings stored in the account's app config. The app config loader
// uses these as they are. Device sync snapshots use the stricter Blossom rules at the bottom of this file.

export const RelayMetadataSchema = z.object({
  relays: z.array(z.object({
    url: z.url(),
    read: z.boolean(),
    write: z.boolean(),
  })),
  updatedAt: z.number(),
  eventId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}) satisfies z.ZodType<RelayMetadata>;

export const BlossomServerMetadataSchema = z.object({
  servers: z.array(z.url()),
  updatedAt: z.number(),
  eventId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  pubkey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  isLocal: z.boolean().optional(),
}) satisfies z.ZodType<BlossomServerMetadata>;

export const UserRelayExclusionsSchema = z.object({
  pubkey: z.string(),
  read: z.array(z.url()),
  write: z.array(z.url()),
});

/** A server URL must use https and must not carry credentials. */
export function isSafeHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

// A copied Blossom list keeps only https servers. An unsafe entry is dropped on its own, and a list left
// empty is dropped entirely, so a copy never leaves the device with no servers.
const SyncedBlossomMetadataSchema = BlossomServerMetadataSchema
  .transform(metadata => ({ ...metadata, servers: metadata.servers.filter(isSafeHttpsUrl) }))
  .refine(metadata => metadata.servers.length > 0);

/**
 * App settings that a device sync snapshot carries: appearance, the Privacy-tab likes setting, and the Blossom
 * upload settings. Relay settings are not synced. Each field is validated on its own.
 */
export const SyncedAppSettingsSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']).optional(),
  colorTheme: z.enum(COLOR_THEME_IDS).optional(),
  overrideSeasonalTheme: z.boolean().optional(),
  likeReactionBackfill: z.boolean().optional(),
  useAppBlossomServers: z.boolean().optional(),
  primaryBlossomServer: z.string().refine(isSafeHttpsUrl).optional(),
  blossomServerMetadata: SyncedBlossomMetadataSchema.optional(),
});
