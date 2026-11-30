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
};

/** Visualizer colors for the palette currently applied to the document. */
export function activeVisualizerPalette(): VisualizerPalette {
  if (typeof document === 'undefined') return VISUALIZER_PALETTES[DEFAULT_COLOR_THEME];
  const active = COLOR_THEME_IDS.find((id) => id !== DEFAULT_COLOR_THEME && document.documentElement.classList.contains(`palette-${id}`));
  return VISUALIZER_PALETTES[active ?? DEFAULT_COLOR_THEME];
}
