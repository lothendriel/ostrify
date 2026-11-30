/** Color palettes a listener can choose in Settings. "ostrify" is the built-in default. */
export const COLOR_THEMES = [
  { id: 'ostrify', label: 'Ostrify', mode: 'system', description: 'The default violet and green look.' },
  { id: 'vinyl', label: 'Vinyl', mode: 'dark', description: 'Near-black with warm amber and cream, like a record sleeve under a lamp.' },
  { id: 'lofi-dusk', label: 'Lo-Fi Dusk', mode: 'dark', description: 'Deep indigo and slate with muted teal and soft peach.' },
  { id: 'neon-synth', label: 'Neon Synth', mode: 'dark', description: 'Midnight blue-black with magenta and electric cyan.' },
  { id: 'paper-press', label: 'Paper Press', mode: 'light', description: 'Warm cream paper with ink-black text and a deep red accent.' },
  { id: 'cassette', label: 'Cassette Tape', mode: 'dark', description: 'Warm charcoal with cream and orange, a subtle grain, and square tape-label edges.' },
  { id: 'postcard', label: 'Vintage Postcard', mode: 'light', description: 'Faded cream landscape backdrop with double-ruled card borders.' },
  { id: 'blueprint', label: 'Blueprint', mode: 'dark', description: 'Deep blue with a fine drafting grid and corner-bracket cards.' },
  { id: 'stained-glass', label: 'Stained Glass', mode: 'dark', description: 'Dark plum with a jewel-toned window pattern and leaded card borders.' },
] as const;

export type ColorTheme = (typeof COLOR_THEMES)[number]['id'];

export const COLOR_THEME_IDS = COLOR_THEMES.map((theme) => theme.id) as [ColorTheme, ...ColorTheme[]];

export const DEFAULT_COLOR_THEME: ColorTheme = 'ostrify';

/** Returns the CSS class applied to the document root for a palette, or null for the default. */
export function colorThemeClass(id: ColorTheme): string | null {
  return id === DEFAULT_COLOR_THEME ? null : `palette-${id}`;
}
