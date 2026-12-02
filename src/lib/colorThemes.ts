/** Calendar looks that holiday themes can apply. */
export type Season = 'october' | 'november' | 'december' | 'valentines';

/** Price of each holiday theme, in US dollars, paid in Bitcoin over Lightning. */
export const HOLIDAY_PRICE_USD = 2;

/**
 * Color palettes a listener can choose in Settings. "ostrify" is the built-in default.
 * Holiday themes (season set) appear in the chooser only after they are purchased.
 */
export const COLOR_THEMES = [
  { id: 'ostrify', label: 'Ostrify', mode: 'system', season: null, description: 'The default violet and green look.' },
  { id: 'vinyl', label: 'Vinyl', mode: 'dark', season: null, description: 'Near-black with warm amber and cream, like a record sleeve under a lamp.' },
  { id: 'lofi-dusk', label: 'Lo-Fi Dusk', mode: 'dark', season: null, description: 'Deep indigo and slate with muted teal and soft peach.' },
  { id: 'neon-synth', label: 'Neon Synth', mode: 'dark', season: null, description: 'Midnight blue-black with magenta and electric cyan.' },
  { id: 'paper-press', label: 'Paper Press', mode: 'light', season: null, description: 'Warm cream paper with ink-black text and a deep red accent.' },
  { id: 'cassette', label: 'Cassette Tape', mode: 'dark', season: null, description: 'Warm charcoal with cream and orange, a subtle grain, and square tape-label edges.' },
  { id: 'postcard', label: 'Vintage Postcard', mode: 'light', season: null, description: 'Faded cream landscape backdrop with double-ruled card borders.' },
  { id: 'blueprint', label: 'Blueprint', mode: 'dark', season: null, description: 'Deep blue with a fine drafting grid and corner-bracket cards.' },
  { id: 'stained-glass', label: 'Stained Glass', mode: 'dark', season: null, description: 'Dark plum with a jewel-toned window pattern and leaded card borders.' },
  { id: 'halloween', label: 'Halloween', mode: 'dark', season: 'october', description: 'Midnight violet with pumpkin orange. Available any time of year.' },
  { id: 'thanksgiving', label: 'Thanksgiving', mode: 'dark', season: 'november', description: 'Harvest browns and golds. Available any time of year.' },
  { id: 'christmas', label: 'Christmas', mode: 'dark', season: 'december', description: 'Evergreen night with garland and bows. Available any time of year.' },
  { id: 'valentines', label: "Valentine's", mode: 'dark', season: 'valentines', description: 'Rose and blush hearts. Available any time of year.' },
  { id: 'dnd', label: 'Dungeons & Dragons', mode: 'dark', season: null, description: 'Dungeon stone, crimson banners, gold trim, and a flaming d20 play button. Available any time of year.' },
] as const;

/** Purchasable palettes that are not tied to a calendar season. */
const SPECIALTY_IDS: readonly string[] = ['dnd'];

export type ColorTheme = (typeof COLOR_THEMES)[number]['id'];

export const COLOR_THEME_IDS = COLOR_THEMES.map((theme) => theme.id) as [ColorTheme, ...ColorTheme[]];

export const DEFAULT_COLOR_THEME: ColorTheme = 'ostrify';

/** Calendar-tied holiday themes that can be purchased (Halloween, Thanksgiving, Christmas, Valentine's). */
export const HOLIDAY_SEASON_THEMES = COLOR_THEMES.filter((theme) => theme.season !== null);

/** Non-seasonal, purchasable specialty themes (e.g. Dungeons & Dragons). */
export const SPECIALTY_THEMES = COLOR_THEMES.filter((theme) => SPECIALTY_IDS.includes(theme.id));

/** All purchasable theme IDs: holiday themes followed by specialty themes. */
export const HOLIDAY_THEMES = [...HOLIDAY_SEASON_THEMES, ...SPECIALTY_THEMES];

export function isHolidayTheme(id: string): boolean {
  return HOLIDAY_THEMES.some((theme) => theme.id === id);
}

/** Nostr accounts that can use every holiday theme without purchasing them. */
export const HOLIDAY_THEME_FREE_PUBKEYS: readonly string[] = [
  '0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed', // npub1q92nwwk8ndllkr6cdslxswt0n6pdgmm6lecpd4rwm89ydw37r0kslptxrw
];

/** True when the account has free access to all holiday themes. */
export function hasFreeHolidayThemes(pubkey: string | undefined): boolean {
  return !!pubkey && HOLIDAY_THEME_FREE_PUBKEYS.includes(pubkey);
}

/** Returns the CSS class applied to the document root for a palette, or null when a holiday or the default is used. */
export function colorThemeClass(id: ColorTheme): string | null {
  const theme = COLOR_THEMES.find((palette) => palette.id === id);
  if (!theme || theme.season !== null || id === DEFAULT_COLOR_THEME) return null;
  return `palette-${id}`;
}

/** Colors the listening-room visualizer uses for each palette. RGB values are comma-separated. */
export interface VisualizerPalette {
  /** Three gradient stops, low to high, for bars, waves, and rings. */
  stops: [string, string, string];
  /** Glow color (RGB) behind the visualizer. */
  glow: string;
  /** Three layered ribbon colors (RGB) for the aurora and tunnel modes. */
  ribbons: [string, string, string];
}

export const VISUALIZER_PALETTES: Record<ColorTheme, VisualizerPalette> = {
  ostrify: { stops: ['#65f4a3', '#b9f6b6', '#c5a4ff'], glow: '130, 234, 186', ribbons: ['82, 246, 176', '153, 128, 255', '113, 204, 244'] },
  vinyl: { stops: ['#ffb84d', '#ffe0a3', '#ff7a4d'], glow: '255, 184, 77', ribbons: ['255, 184, 77', '255, 122, 77', '240, 220, 170'] },
  'lofi-dusk': { stops: ['#7fd8c8', '#c9e7e0', '#f6b98f'], glow: '127, 216, 200', ribbons: ['127, 216, 200', '246, 185, 143', '160, 170, 240'] },
  'neon-synth': { stops: ['#00f0ff', '#ff4fd8', '#fff27a'], glow: '0, 240, 255', ribbons: ['0, 240, 255', '255, 79, 216', '150, 110, 255'] },
  'paper-press': { stops: ['#f0b8a8', '#f7e2b5', '#e0786c'], glow: '232, 120, 108', ribbons: ['232, 120, 108', '247, 226, 181', '200, 150, 110'] },
  cassette: { stops: ['#ff8a3d', '#ffd166', '#e8553d'], glow: '255, 138, 61', ribbons: ['255, 138, 61', '255, 209, 102', '232, 85, 61'] },
  postcard: { stops: ['#8fc9e6', '#e9d9a9', '#c98f6b'], glow: '143, 201, 230', ribbons: ['143, 201, 230', '233, 217, 169', '201, 143, 107'] },
  blueprint: { stops: ['#5fd4ff', '#a8ecff', '#3a8fd9'], glow: '95, 212, 255', ribbons: ['95, 212, 255', '168, 236, 255', '58, 143, 217'] },
  'stained-glass': { stops: ['#ff4d6d', '#ffc83d', '#3ddc84'], glow: '255, 77, 109', ribbons: ['255, 77, 109', '255, 200, 61', '61, 220, 132'] },
  halloween: { stops: ['#ff9d25', '#ffd27a', '#a94c0c'], glow: '255, 157, 37', ribbons: ['255, 157, 37', '255, 122, 40', '125, 28, 143'] },
  thanksgiving: { stops: ['#d9822b', '#f2c078', '#8a4b1f'], glow: '217, 130, 43', ribbons: ['217, 130, 43', '242, 192, 120', '138, 75, 31'] },
  christmas: { stops: ['#ff4d4d', '#3ddc84', '#ffd166'], glow: '255, 77, 77', ribbons: ['255, 77, 77', '61, 220, 132', '255, 209, 102'] },
  valentines: { stops: ['#ff548d', '#ffe7f1', '#ff9bc7'], glow: '255, 84, 141', ribbons: ['255, 84, 141', '255, 231, 241', '255, 155, 199'] },
  dnd: { stops: ['#ff5a2e', '#ffc83d', '#8e1b1b'], glow: '255, 90, 46', ribbons: ['255, 90, 46', '255, 200, 61', '142, 27, 27'] },
};

/** Visualizer colors for the palette currently applied to the document, including calendar looks. */
export function activeVisualizerPalette(): VisualizerPalette {
  if (typeof document === 'undefined') return VISUALIZER_PALETTES[DEFAULT_COLOR_THEME];
  const classes = document.documentElement.classList;
  const active = COLOR_THEMES.find((theme) => {
    const name = theme.season ?? colorThemeClass(theme.id);
    return name !== null && classes.contains(name);
  });
  return VISUALIZER_PALETTES[active?.id ?? DEFAULT_COLOR_THEME];
}
