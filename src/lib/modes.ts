import type { IconName } from '@/components/ui/Icon';
import { VISUALIZERS, type PlayerMode } from '@/store/settings';

/** One outline family, so the dock reads as a set. */
const ICONS: Record<PlayerMode, IconName> = {
  canvas: 'filmstrip',
  cover: 'album',
  cassette: 'cassette',
  lyrics: 'format-quote-open',
  video: 'television-play',
  spectrum: 'poll',
  led: 'dots-grid',
  mirror: 'reflect-vertical',
  radial: 'radar',
  vu: 'gauge',
  scope: 'sine-wave',
};

/** Every stage mode the player offers, in display order. */
export const MODES: { id: PlayerMode; icon: IconName; label: string; detail: string }[] = [
  { id: 'cover', icon: ICONS.cover, label: 'Carátula', detail: 'Portada del álbum' },
  ...VISUALIZERS.map((v) => ({ id: v.id, icon: ICONS[v.id], label: v.name, detail: v.detail })),
];

export const modeInfo = (id: PlayerMode) => MODES.find((m) => m.id === id) ?? MODES[0];
