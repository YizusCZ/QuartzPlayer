/**
 * Quartz design tokens.
 * Dark, low-glare surfaces with a user-selectable accent (amber by default).
 * `colors` is mutated in place by `applyAccent`; components that paint the
 * accent subscribe with `useAccent()` so they re-render when it changes.
 */
import { StyleSheet } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { useSettings } from '@/store/settings';

export const colors = {
  bg: '#0B0B0C',
  surface: '#151517',
  surface2: '#1D1D20',
  surface3: '#26262A',
  line: '#2C2C31',
  text: '#F2F0EC',
  textDim: '#A19D96',
  textMute: '#6B6863',
  accent: '#F5F1E8',
  accentSoft: 'rgba(245,241,232,0.16)',
  /** Text/icon colour on top of an accent fill. */
  onAccent: '#15120E',
  hires: '#D9B45A',
  hiresDeep: '#8A6A22',
  danger: '#E5484D',
  ok: '#46A758',
  /** Always solid, for whatever must hide what is behind it. */
  base: '#0B0B0C',
  /** Things floating over content: dialogs, sheets, tutorials and the mini player. */
  floating: '#17171C',
  floatingBar: '#1D1D24',
  /** Controls sitting inside a floating sheet or dialog. */
  floatingControl: '#262630',
};

/**
 * The app's style, picked in Ajustes and applied at launch (tokens are read
 * when each screen's StyleSheet is built, so changing it restarts Quartz):
 *   - mise:    the default. Mise (en scène): the player's cinema look across the
 *              whole app, a dim projection of what is playing behind every screen.
 *   - glass:   Liquid Glass, translucent panes over the cover's colours.
 *   - classic: solid dark surfaces.
 * Each choice but the default leaves a marker file in the documents folder.
 */
export type AppStyle = 'classic' | 'glass' | 'mise';

const glassOffFile = () => new File(Paths.document, 'quartz-liquid-glass-off');
const glassFile = () => new File(Paths.document, 'quartz-liquid-glass');
const miseFile = () => new File(Paths.document, 'quartz-style-mise');

function readStyle(): AppStyle {
  try {
    if (miseFile().exists) return 'mise';
    if (glassOffFile().exists) return 'classic';
    return glassFile().exists ? 'glass' : 'mise';
  } catch {
    return 'mise';
  }
}

export const appStyle: AppStyle = readStyle();
export const glassOn = appStyle === 'glass';
export const miseOn = appStyle === 'mise';

export function saveStyle(style: AppStyle) {
  const markers = { mise: miseFile(), glass: glassFile(), classic: glassOffFile() };
  for (const [name, file] of Object.entries(markers)) {
    if (name === style) {
      if (!file.exists) file.create();
    } else if (file.exists) file.delete();
  }
}

if (glassOn) {
  Object.assign(colors, {
    bg: 'transparent',
    surface: 'rgba(255,255,255,0.085)',
    surface2: 'rgba(255,255,255,0.13)',
    surface3: 'rgba(255,255,255,0.19)',
    line: 'rgba(255,255,255,0.16)',
    // High-opacity smoked glass so dialogs, sheets, toasts & tours stay 100% legible.
    floating: 'rgba(20,20,28,0.985)',
    floatingBar: 'rgba(24,24,34,0.965)',
    floatingControl: 'rgba(255,255,255,0.12)',
    textDim: 'rgba(255,255,255,0.76)',
    textMute: 'rgba(255,255,255,0.52)',
  });
}

if (miseOn) {
  // A dark auditorium: near-black, warm projector-white type, panels that are
  // barely-there smoke over the projection rather than cards.
  Object.assign(colors, {
    bg: 'transparent',
    base: '#060607',
    surface: 'rgba(255,248,236,0.055)',
    surface2: 'rgba(255,248,236,0.095)',
    surface3: 'rgba(255,248,236,0.15)',
    line: 'rgba(255,248,236,0.1)',
    text: '#F5F1E8',
    textDim: 'rgba(245,241,232,0.72)',
    textMute: 'rgba(245,241,232,0.5)',
    floating: 'rgba(13,12,14,0.985)',
    floatingBar: 'rgba(17,16,19,0.985)',
    floatingControl: 'rgba(255,248,236,0.1)',
  });
}

/** The lit edge of a pane; a faint hairline in Mise, nothing in Clásico. */
export const glassEdge = glassOn
  ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.22)' }
  : miseOn
    ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,248,236,0.12)' }
    : {};

export const ACCENTS: { name: string; hex: string }[] = [
  { name: 'Blanco', hex: '#F5F1E8' },
  { name: 'Ámbar', hex: '#F08A24' },
  { name: 'Coral', hex: '#FF6B5B' },
  { name: 'Rosa', hex: '#F25CA2' },
  { name: 'Magenta', hex: '#D94BD1' },
  { name: 'Violeta', hex: '#9B7BFF' },
  { name: 'Azul', hex: '#4E9BFF' },
  { name: 'Turquesa', hex: '#2EC4B6' },
  { name: 'Menta', hex: '#5DD39E' },
  { name: 'Lima', hex: '#B5E655' },
  { name: 'Oro', hex: '#D9B45A' },
  { name: 'Plata', hex: '#C9CDD2' },
  { name: 'Rojo', hex: '#E5484D' },
];

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function applyAccent(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex) || colors.accent === hex) return;
  const [r, g, b] = rgb(hex);
  colors.accent = hex;
  colors.accentSoft = `rgba(${r},${g},${b},0.16)`;
  // Relative luminance → dark or light ink on accent fills.
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  colors.onAccent = lum > 0.45 ? '#15120E' : '#FFFFFF';
}

export function withAlpha(hex: string, a: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/** Subscribe a component to accent changes (returns the current accent). */
export function useAccent(): string {
  const accent = useSettings((s) => s.accent);
  applyAccent(accent);
  return accent;
}

export const fonts = {
  regular: 'Barlow_400Regular',
  medium: 'Barlow_500Medium',
  semibold: 'Barlow_600SemiBold',
  bold: 'Barlow_700Bold',
  condensed: 'BarlowCondensed_600SemiBold',
  condensedBold: 'BarlowCondensed_700Bold',
  brand: 'Michroma_400Regular',
  hand: 'Caveat_600SemiBold',
} as const;

// Mise frames things a little squarer, like a screen rather than a bubble.
export const radius = miseOn ? ({ sm: 6, md: 10, lg: 16, xl: 22 } as const) : ({ sm: 8, md: 14, lg: 20, xl: 28 } as const);
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
