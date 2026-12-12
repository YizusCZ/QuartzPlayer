/**
 * Salida bit-perfect a un DAC USB (Android 14+): Android deja de mezclar y remuestrear
 * y el DAC recibe el audio a la frecuencia y profundidad de la canción. Mientras está
 * activa, el volumen se controla en el DAC y los sonidos del sistema no suenan por él.
 * El ecualizador y los efectos de Quartz siguen aplicándose si los tienes encendidos.
 */
import { create } from 'zustand';
import { AudioRouteModule } from '../../modules/audio-route';
import { trackById, useLibrary } from '@/store/library';
import { usePlayer } from '@/store/player';
import { useSettings } from '@/store/settings';
import { useAudioRoute } from './route';

/** Formato que el sistema aceptó ("96000:PCM 24-bit"), o null si no está activa. */
export const useBitPerfect = create<{ active: string | null; supported: boolean }>()(() => ({
  active: null,
  supported: false,
}));

let lastKey = '';

function apply() {
  const on = useSettings.getState().bitPerfect;
  const route = useAudioRoute.getState().route;
  const usb = route?.kind === 'usb';
  const supported = usb && AudioRouteModule.bitPerfectFormats().length > 0;
  if (useBitPerfect.getState().supported !== supported) useBitPerfect.setState({ supported });
  if (!on || !supported) {
    if (lastKey) {
      AudioRouteModule.setBitPerfect(0, 0);
      lastKey = '';
      useBitPerfect.setState({ active: null });
    }
    return;
  }
  const p = usePlayer.getState();
  const t = trackById(useLibrary.getState(), p.queue[p.index]);
  // YouTube llega en Opus a 48 kHz; un archivo sin datos se trata como calidad CD.
  const rate = t?.source === 'youtube' ? 48000 : (t?.format.sampleRate ?? 44100);
  const depth = t?.source === 'youtube' ? 16 : (t?.format.bitDepth ?? 16);
  const key = `${route?.name}|${rate}|${depth}`;
  if (key === lastKey) return;
  lastKey = key;
  useBitPerfect.setState({ active: AudioRouteModule.setBitPerfect(rate, depth) });
}

let started = false;
export function startBitPerfect() {
  if (started || !AudioRouteModule.available) return;
  started = true;
  usePlayer.subscribe((s, prev) => {
    if (s.loadSeq !== prev.loadSeq) apply();
  });
  useAudioRoute.subscribe(() => apply());
  useSettings.subscribe((s, prev) => {
    if (s.bitPerfect !== prev.bitPerfect) {
      lastKey = '';
      apply();
    }
  });
  apply();
}
