import { ReactNode, useEffect } from 'react';
import { z } from 'zod';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { AppContext, type AppConfig, type AppContextType, type Theme, type UserRelayExclusions } from '@/contexts/AppContext';
import { APP_RELAYS, isRequiredAppRelay, normalizeRelayAddress } from '@/lib/appRelays';
import { normalizeRelayUrl as parseRelayUrl } from '@/lib/outboxRelays';
import { BlossomServerMetadataSchema, RelayMetadataSchema, UserRelayExclusionsSchema } from '@/lib/appConfigSchemas';
import { useOctober } from '@/hooks/useOctober';
import { useCalendarMonth } from '@/hooks/useCalendarMonth';
import { useDecember } from '@/hooks/useDecember';
import { useValentines } from '@/hooks/useValentines';
import { COLOR_THEMES, COLOR_THEME_IDS, DEFAULT_COLOR_THEME, HOLIDAY_THEMES, colorThemeClass, hasFreeHolidayThemes, isHolidayTheme, type ColorTheme, type Season } from '@/lib/colorThemes';
import { useNostrLogin } from '@nostrify/react/login';

/** Art variables each calendar look needs, applied while that look is active. */
const SEASON_ART: Record<Season, Record<string, string>> = {
  october: { '--october-art': 'url("/images/october-night.webp")' },
  november: {
    '--november-art': 'url("/images/november-harvest.webp")',
    '--november-player': 'url("/images/november-player.webp")',
    '--november-pie': 'url("/images/november-pumpkin-pie.webp")',
  },
  december: {
    '--december-art': 'url("/images/december-night.webp")',
    '--december-garland': 'url("/images/december-garland.webp")',
    '--december-bow': 'url("/images/december-bow.webp")',
    '--december-player': 'url("/images/december-player.webp")',
  },
  valentines: {
    '--valentines-art': 'url("/images/valentines-sunset.webp")',
    '--valentines-heart': 'url("/images/valentines-heart.webp")',
  },
};

interface AppProviderProps {
  children: ReactNode;
  /** Application storage key */
  storageKey: string;
  /** Default app configuration */
  defaultConfig: AppConfig;
}

// Zod schema for AppConfig validation
const AppConfigSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']),
  colorTheme: z.enum(COLOR_THEME_IDS).optional(),
  overrideSeasonalTheme: z.boolean().optional(),
  ownedHolidayThemes: z.array(z.string()).optional(),
  relayMetadata: RelayMetadataSchema,
  appRelayMetadata: RelayMetadataSchema,
  userRelayMetadata: RelayMetadataSchema,
  userRelayPubkey: z.string(),
  includeUserRelays: z.boolean(),
  excludedUserRelays: UserRelayExclusionsSchema,
  // Single-list switches saved before read and write could be set separately. Read once to migrate.
  excludedUserRelayUrls: z.array(z.url()).optional(),
  excludedUserRelayPubkey: z.string().optional(),
  blossomServerMetadata: BlossomServerMetadataSchema,
  useAppBlossomServers: z.boolean(),
  primaryBlossomServer: z.url().optional(),
  likeReactionBackfill: z.boolean().optional(),
}) satisfies z.ZodType<AppConfig>;

/**
 * Per-field validators for the stored app config. Each top-level setting is checked on its own so
 * one malformed value (for example a relay URL an older schema accepted) discards only that field
 * instead of resetting the whole config to defaults on load.
 */
const AppConfigFieldSchemas = {
  theme: AppConfigSchema.shape.theme,
  colorTheme: AppConfigSchema.shape.colorTheme,
  overrideSeasonalTheme: AppConfigSchema.shape.overrideSeasonalTheme,
  ownedHolidayThemes: AppConfigSchema.shape.ownedHolidayThemes,
  relayMetadata: AppConfigSchema.shape.relayMetadata,
  appRelayMetadata: AppConfigSchema.shape.appRelayMetadata,
  userRelayMetadata: AppConfigSchema.shape.userRelayMetadata,
  userRelayPubkey: AppConfigSchema.shape.userRelayPubkey,
  includeUserRelays: AppConfigSchema.shape.includeUserRelays,
  excludedUserRelays: AppConfigSchema.shape.excludedUserRelays,
  excludedUserRelayUrls: AppConfigSchema.shape.excludedUserRelayUrls,
  excludedUserRelayPubkey: AppConfigSchema.shape.excludedUserRelayPubkey,
  blossomServerMetadata: AppConfigSchema.shape.blossomServerMetadata,
  useAppBlossomServers: AppConfigSchema.shape.useAppBlossomServers,
  primaryBlossomServer: AppConfigSchema.shape.primaryBlossomServer,
  likeReactionBackfill: AppConfigSchema.shape.likeReactionBackfill,
} as const;

/**
 * Parse stored app config defensively: JSON must be an object, then each known field is validated
 * independently. Unknown keys are ignored, invalid values are dropped, and the result is partial.
 * This keeps a single corrupt setting from resetting every other preference.
 */
function deserializeAppConfig(value: string): Partial<AppConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return {};
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(AppConfigFieldSchemas)) {
    if (!(key in source)) continue;
    const candidate = source[key];
    if (candidate === undefined) continue;
    const parsed = schema.safeParse(candidate);
    if (parsed.success) result[key] = parsed.data;
  }
  return result as Partial<AppConfig>;
}

export function AppProvider(props: AppProviderProps) {
  const {
    children,
    storageKey,
    defaultConfig,
  } = props;

  // App configuration state with localStorage persistence
  const [rawConfig, setConfig] = useLocalStorage<Partial<AppConfig>>(
    storageKey,
    {},
    {
      serialize: JSON.stringify,
      deserialize: deserializeAppConfig,
    }
  );

  // Generic config updater with callback pattern
  const updateConfig = (updater: (currentConfig: Partial<AppConfig>) => Partial<AppConfig>) => {
    setConfig(updater);
  };

  // Migrate old app-only relay settings: preserve the user's read/write choices
  // for defaults that remain, add the newly recommended defaults, drop relays
  // that were removed from the recommended set, and retain explicitly custom relays.
  const legacyRelayMetadata = rawConfig.relayMetadata;
  const normalizeRelayUrl = (url: string): string => url.trim().replace(/\/+$/, '').toLowerCase();
  // Addresses Ostrify previously recommended. Saved copies are dropped so the current relay
  // (the required relay in defaultConfig.appRelayMetadata) replaces them instead of remaining
  // in the list as a custom relay beside it.
  const retiredOstrifyRelayUrls = new Set([
    'wss://relay.studio314.us/nostrrelay/ostrify',
    'wss://ostrify.feeds.relay.tools',
  ]);
  const legacyRecommendedRelayUrls = new Set([
    ...retiredOstrifyRelayUrls,
    'wss://drops.basspistol.org',
    'wss://relay.lightning.fm',
    'wss://relay.wavlake.com',
    'wss://relay.fountain.fm',
    'wss://lightningrelay.com',
    'wss://nostr.land',
    'wss://relay.nostr.band',
    'wss://purplepag.es',
    'wss://nos.lol',
    'wss://relay.nostr.net',
    'wss://relay.noswhere.com',
    'wss://relay.primal.net',
    'wss://relay.damus.io',
    'wss://nostr.wine',
    'wss://relay.snort.social',
    'wss://relay.ditto.pub',
    'wss://relay.dreamith.to',
  ]);
  const migratedLegacyRelays = legacyRelayMetadata
    ? legacyRelayMetadata.updatedAt === 0
      ? defaultConfig.appRelayMetadata.relays
      : [
          ...defaultConfig.appRelayMetadata.relays.map(relay => {
            const previous = legacyRelayMetadata.relays.find(saved => normalizeRelayUrl(saved.url) === normalizeRelayUrl(relay.url));
            return previous
              ? { ...relay, read: previous.read, write: previous.write }
              : legacyRelayMetadata.relays.some(saved => legacyRecommendedRelayUrls.has(normalizeRelayUrl(saved.url)))
                ? relay
                : { ...relay, read: false, write: false };
          }),
          ...legacyRelayMetadata.relays
            .filter(relay => !legacyRecommendedRelayUrls.has(normalizeRelayUrl(relay.url)))
            .map(relay => ({ ...relay })),
        ]
    : defaultConfig.appRelayMetadata.relays;
  const appRelayMetadata = rawConfig.appRelayMetadata ?? {
    relays: migratedLegacyRelays,
    updatedAt: legacyRelayMetadata?.updatedAt ?? 0,
  };
  const userRelayMetadata = rawConfig.userRelayMetadata ?? defaultConfig.userRelayMetadata;
  const userRelayPubkey = rawConfig.userRelayPubkey ?? defaultConfig.userRelayPubkey;
  const includeUserRelays = rawConfig.includeUserRelays ?? defaultConfig.includeUserRelays;
  // Saved switches win. Otherwise a single-list setting from before read and write were separate is
  // applied to both, so nothing changes for anyone who already removed a relay.
  const legacy = rawConfig as Partial<AppConfig> & { excludedUserRelayUrls?: string[]; excludedUserRelayPubkey?: string };
  const savedExclusions = rawConfig.excludedUserRelays ?? (legacy.excludedUserRelayUrls || legacy.excludedUserRelayPubkey !== undefined
    ? { pubkey: legacy.excludedUserRelayPubkey ?? '', read: legacy.excludedUserRelayUrls ?? [], write: legacy.excludedUserRelayUrls ?? [] }
    : undefined);
  const savedPubkey = savedExclusions?.pubkey ?? defaultConfig.excludedUserRelays.pubkey;
  // Switches only apply to the account they were saved for.
  const ownsSwitches = !!userRelayPubkey && savedPubkey === userRelayPubkey;
  const excludedUserRelays: UserRelayExclusions = {
    pubkey: savedPubkey,
    read: ownsSwitches ? savedExclusions?.read ?? [] : [],
    write: ownsSwitches ? savedExclusions?.write ?? [] : [],
  };
  // Reading from the NIP-65 read relays is controlled by the read switch, and publishing by the write switch.
  const effectiveIncludeUserRelays = includeUserRelays && !!userRelayPubkey && userRelayPubkey === excludedUserRelays.pubkey;
  const requiredRelay = APP_RELAYS.relays.find(relay => isRequiredAppRelay(relay.url));
  // Drop malformed addresses (for example an old https:// entry) and duplicates before they reach
  // the relay pool: an unusable URL would otherwise fail the whole query that includes it.
  const seenAppRelays = new Set<string>();
  const appRelays = appRelayMetadata.relays.filter(relay => {
    if (!parseRelayUrl(relay.url)) return false;
    if (retiredOstrifyRelayUrls.has(normalizeRelayAddress(relay.url))) return false;
    const key = normalizeRelayAddress(relay.url);
    if (seenAppRelays.has(key)) return false;
    seenAppRelays.add(key);
    return true;
  });
  const normalizedAppRelays = [
    ...(requiredRelay && !appRelays.some(relay => isRequiredAppRelay(relay.url)) ? [requiredRelay] : []),
    ...appRelays.map(relay => isRequiredAppRelay(relay.url) && requiredRelay ? { ...relay, url: requiredRelay.url, read: true, write: true } : relay),
  ];
  const readSwitchedOff = new Set(excludedUserRelays.read.map(normalizeRelayUrl));
  const writeSwitchedOff = new Set(excludedUserRelays.write.map(normalizeRelayUrl));
  const appRelayMap = new Map(normalizedAppRelays.map(relay => [normalizeRelayUrl(relay.url), { ...relay }]));
  // Duplicate entries in a saved list keep their first address and combine both markers.
  const mergedUserRelays = new Map<string, { url: string; read: boolean; write: boolean }>();
  for (const relay of userRelayMetadata.relays) {
    if (!userRelayPubkey || !parseRelayUrl(relay.url)) continue;
    const key = normalizeRelayUrl(relay.url);
    const existing = mergedUserRelays.get(key);
    mergedUserRelays.set(key, {
      url: existing?.url ?? relay.url,
      read: (existing?.read ?? false) || relay.read,
      write: (existing?.write ?? false) || relay.write,
    });
  }
  for (const [key, relay] of mergedUserRelays) {
    const readOn = effectiveIncludeUserRelays && relay.read && !readSwitchedOff.has(key);
    const writeOn = relay.write && !writeSwitchedOff.has(key);
    if (!readOn && !writeOn) continue;
    const existing = appRelayMap.get(key);
    appRelayMap.set(key, {
      url: existing?.url ?? relay.url,
      read: (existing?.read ?? false) || readOn,
      write: (existing?.write ?? false) || writeOn,
    });
  }
  const relays = [...appRelayMap.values()];
  const config: AppConfig = {
    ...defaultConfig,
    ...rawConfig,
    appRelayMetadata: { ...appRelayMetadata, relays: normalizedAppRelays },
    userRelayMetadata,
    userRelayPubkey,
    includeUserRelays,
    excludedUserRelays,
    relayMetadata: {
      ...defaultConfig.relayMetadata,
      updatedAt: Math.max(appRelayMetadata.updatedAt, effectiveIncludeUserRelays ? userRelayMetadata.updatedAt : 0),
      relays,
    },
  };

  const appContextValue: AppContextType = {
    config,
    updateConfig,
  };

  // Seasonal looks are temporary and never modify the saved preference. A calendar look applies to everyone
  // during its month unless the listener overrides it. Otherwise a purchased holiday theme the listener chose can apply.
  const scheduledOctober = useOctober();
  const scheduledNovember = useCalendarMonth(10);
  const scheduledDecember = useDecember();
  const scheduledValentines = useValentines();
  const calendarSeason: Season | null = scheduledOctober
    ? 'october'
    : scheduledNovember
      ? 'november'
      : scheduledDecember
        ? 'december'
        : scheduledValentines
          ? 'valentines'
          : null;
  const seasonalOn = !!calendarSeason && !config.overrideSeasonalTheme;

  // A holiday theme applies only once purchased; otherwise the default look is used.
  // Certain accounts have free access to every holiday theme.
  const freeHolidays = hasFreeHolidayThemes(useNostrLogin().logins[0]?.pubkey);
  const owned = freeHolidays ? HOLIDAY_THEMES.map((theme) => theme.id) : (config.ownedHolidayThemes ?? []);
  const requested = COLOR_THEME_IDS.find((id) => id === config.colorTheme) ?? DEFAULT_COLOR_THEME;
  const ownsRequested = !isHolidayTheme(requested) || owned.includes(requested);
  const colorTheme: ColorTheme = seasonalOn || !ownsRequested ? DEFAULT_COLOR_THEME : requested;
  const activeSeason: Season | null = seasonalOn ? calendarSeason : (HOLIDAY_THEMES.find((theme) => theme.id === colorTheme)?.season ?? null);
  const paletteMode = COLOR_THEMES.find((palette) => palette.id === colorTheme)?.mode ?? 'system';
  useApplyTheme(colorTheme === DEFAULT_COLOR_THEME ? config.theme : paletteMode === 'system' ? config.theme : paletteMode);
  useApplyColorTheme(colorTheme);
  // One seasonal look is applied at a time: the calendar look, or a purchased holiday theme the listener chose.
  useEffect(() => {
    const root = document.documentElement;
    const seasons = Object.keys(SEASON_ART) as Season[];
    const variables = Object.values(SEASON_ART).flatMap((art) => Object.keys(art));
    const clear = () => {
      root.classList.remove(...seasons);
      for (const name of variables) root.style.removeProperty(name);
    };
    clear();
    if (activeSeason) {
      root.classList.add(activeSeason);
      for (const [name, value] of Object.entries(SEASON_ART[activeSeason])) root.style.setProperty(name, value);
    }
    return clear;
  }, [activeSeason]);

  return (
    <AppContext.Provider value={appContextValue}>
      {children}
    </AppContext.Provider>
  );
}

/**
 * Hook to apply the chosen color palette class to the document root
 */
function useApplyColorTheme(colorTheme: ColorTheme) {
  useEffect(() => {
    const root = window.document.documentElement;
    const classes = COLOR_THEME_IDS.map((id) => colorThemeClass(id)).filter((name): name is string => name !== null);
    root.classList.remove(...classes);

    const className = colorThemeClass(colorTheme);
    if (className) root.classList.add(className);

    // Palette artwork is supplied as variables so the stylesheet never references
    // public-folder paths directly.
    const assets = PALETTE_ASSETS[colorTheme];
    root.style.removeProperty('--palette-art');
    root.style.removeProperty('--palette-header-art');
    root.style.removeProperty('--palette-grain');
    root.style.removeProperty('--palette-page-art');
    root.style.removeProperty('--palette-player-art');
    if (assets?.art) root.style.setProperty('--palette-art', `url("${assets.art}")`);
    if (assets?.header) root.style.setProperty('--palette-header-art', `url("${assets.header}")`);
    if (assets?.grain) root.style.setProperty('--palette-grain', `url("${assets.grain}")`);
    if (assets?.pageArt) root.style.setProperty('--palette-page-art', `url("${assets.pageArt}")`);
    if (assets?.playerArt) root.style.setProperty('--palette-player-art', `url("${assets.playerArt}")`);
    return () => {
      root.style.removeProperty('--palette-art');
      root.style.removeProperty('--palette-grain');
      root.style.removeProperty('--palette-page-art');
      root.style.removeProperty('--palette-player-art');
    };
  }, [colorTheme]);
}

/** Image and texture files used by palettes; only palettes that need them appear here. */
const PALETTE_ASSETS: Partial<Record<ColorTheme, { art?: string; header?: string; grain?: string; pageArt?: string; playerArt?: string }>> = {
  cassette: { grain: '/palettes/grain.svg', header: '/images/cassette-header.webp' },
  'paper-press': { grain: '/palettes/grain.svg', header: '/images/paper-press-header.webp' },
  blueprint: { header: '/images/blueprint-header.webp' },
  postcard: { art: '/palettes/postcard.webp', header: '/images/postcard-header.webp' },
  'neon-synth': { header: '/images/neon-synth-header.webp' },
  'lofi-dusk': { header: '/images/lofi-dusk-header.webp' },
  vinyl: { header: '/images/vinyl-header.webp' },
  'stained-glass': { art: '/palettes/stained-glass.webp', header: '/palettes/stained-glass.webp' },
  // The tabletop artwork is the content header on every page, not only on Home.
  dnd: { art: '/palettes/dnd-player-source.webp', header: '/palettes/dnd-main-bg.webp', playerArt: '/palettes/dnd-player-bg.webp' },
};

/**
 * Hook to apply theme changes to the document root
 */
function useApplyTheme(theme: Theme) {
  useEffect(() => {
    const root = window.document.documentElement;

    root.classList.remove('light', 'dark');

    if (theme === 'system') {
      const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
        .matches
        ? 'dark'
        : 'light';

      root.classList.add(systemTheme);
      return;
    }

    root.classList.add(theme);
  }, [theme]);

  // Handle system theme changes when theme is set to "system"
  useEffect(() => {
    if (theme !== 'system') return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

    const handleChange = () => {
      const root = window.document.documentElement;
      root.classList.remove('light', 'dark');

      const systemTheme = mediaQuery.matches ? 'dark' : 'light';
      root.classList.add(systemTheme);
    };

    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [theme]);
}
