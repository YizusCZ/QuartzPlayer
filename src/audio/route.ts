/**
 * Live audio output route (headphones, AirPods, Bluetooth, USB DAC, speaker).
 */
import { PermissionsAndroid, Platform } from 'react-native';
import { create } from 'zustand';
import { AudioRouteModule, type AudioRoute } from '../../modules/audio-route';
import type { IconName } from '@/components/ui/Icon';
import { khz } from '@/library/types';

export type { AudioRoute };

export const useAudioRoute = create<{ route: AudioRoute | null }>()(() => ({ route: null }));

let started = false;
let askedBt = false;

async function maybeAskBluetooth(r: AudioRoute) {
  if (Platform.OS !== 'android' || !r.needsPermission || askedBt) return;
  askedBt = true;
  try {
    const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT, {
      title: 'Detalles de tus audífonos',
      message: 'Quartz puede mostrar el códec y la frecuencia de tus audífonos Bluetooth.',
      buttonPositive: 'Permitir',
      buttonNegative: 'Ahora no',
    });
    if (res === PermissionsAndroid.RESULTS.GRANTED) {
      const fresh = AudioRouteModule.refresh();
      if (fresh) useAudioRoute.setState({ route: fresh });
    }
  } catch {
    // ignore
  }
}

export function startAudioRoute() {
  if (started || !AudioRouteModule.available) return;
  started = true;
  const update = (r: AudioRoute | null) => {
    if (!r) return;
    useAudioRoute.setState({ route: r });
    void maybeAskBluetooth(r);
  };
  AudioRouteModule.addListener(update);
  update(AudioRouteModule.getCurrent());
  void import('./bitPerfect').then((m) => m.startBitPerfect());
}

const EARBUDS = /airpods(?! max)|buds|pods|earbud|tws|wf-|free ?buds|in-?ear|nothing ear|pixel buds/i;
const OVER_EAR = /airpods max|wh-|headphone|momentum|bose|quietcomfort|studio/i;

export function routeIcon(r: AudioRoute | null): IconName {
  if (!r) return 'cellphone-sound';
  const name = r.name ?? '';
  switch (r.kind) {
    case 'bluetooth':
    case 'ble':
      if (EARBUDS.test(name)) return 'earbuds';
      if (OVER_EAR.test(name)) return 'headphones-bluetooth';
      return /speaker|bocina|jbl|soundlink|boom/i.test(name) ? 'speaker-wireless' : 'headphones-bluetooth';
    case 'wired':
      return 'headphones';
    case 'usb':
      return 'usb-port';
    case 'airplay':
      return 'cast-audio';
    case 'hdmi':
      return 'television';
    case 'car':
      return 'car';
    case 'hearing':
      return 'ear-hearing';
    default:
      return 'cellphone-sound';
  }
}

export function routeKindLabel(r: AudioRoute): string {
  switch (r.kind) {
    case 'wired':
      return 'Audífonos con cable';
    case 'bluetooth':
      return 'Bluetooth';
    case 'ble':
      return 'Bluetooth LE Audio';
    case 'usb':
      return 'DAC / audífonos USB';
    case 'airplay':
      return 'AirPlay';
    case 'hdmi':
      return 'HDMI';
    case 'car':
      return 'Auto';
    case 'hearing':
      return 'Audífono auditivo';
    case 'speaker':
      return 'Altavoz del teléfono';
    default:
      return 'Salida de audio';
  }
}

export function routeName(r: AudioRoute): string {
  return r.name?.trim() || routeKindLabel(r);
}

/** e.g. "AAC · 44.1 kHz" or "24-bit · 96 kHz". */
export function routeFormat(r: AudioRoute): string {
  const parts: string[] = [];
  if (r.codec) parts.push(r.codec);
  if (r.codecBitDepth) parts.push(`${r.codecBitDepth}-bit`);
  const rate = r.codecSampleRate ?? r.sampleRate;
  if (rate) parts.push(khz(rate));
  return parts.join(' · ');
}

/** Bluetooth codecs that can carry more than CD quality. */
const HI_RES_CODECS = /^(LDAC|aptX HD|aptX Adaptive|aptX Lossless|LHDC)$/i;

/**
 * Whether this output really plays beyond CD quality (more than 48 kHz or more
 * than 16 bits reaching the ear). The phone's speaker and earpiece never do,
 * even though their mixer takes 32-bit float. Over Bluetooth it depends on the
 * negotiated codec: LDAC at 44.1 kHz / 16 bits is not Hi-Res, aptX HD at 24 bits is.
 */
export function routeHiRes(r: AudioRoute | null): boolean {
  if (!r) return false;
  switch (r.kind) {
    case 'speaker':
    case 'hearing':
    case 'airplay':
    case 'car':
      return false;
    case 'bluetooth':
    case 'ble':
      if (!r.codec || !HI_RES_CODECS.test(r.codec)) return false;
      return (r.codecSampleRate ?? 0) > 48000 || (r.codecBitDepth ?? 0) >= 24;
    default: {
      const maxRate = Math.max(0, ...r.supportedRates);
      const deep = r.encodings.some((e) => /24-bit|32-bit/.test(e));
      return maxRate > 48000 || deep;
    }
  }
}

/** One line on the quality an output reaches, for the engine screen. */
export function routeQualityNote(r: AudioRoute): string | null {
  if (r.kind === 'speaker')
    return 'El altavoz reproduce como máximo a 48 kHz; para Hi-Res usa un DAC USB o auriculares LDAC.';
  if (r.kind === 'bluetooth' || r.kind === 'ble') {
    if (r.needsPermission) return 'Permite el acceso a dispositivos cercanos para ver el códec de tus auriculares.';
    if (!r.codec) return 'Android no muestra el códec de estos auriculares.';
    if (routeHiRes(r))
      return `${r.codec} en alta resolución: más detalle que un CD, aunque se comprime para transmitirse.`;
    if (HI_RES_CODECS.test(r.codec))
      return `${r.codec} está en modo estándar. En Opciones de desarrollador puedes subir la calidad de LDAC a 96 kHz o 24 bits.`;
    return `${r.codec} comprime el audio por debajo de la calidad de CD. Para Hi-Res, usa auriculares con LDAC o aptX HD, o cable.`;
  }
  return null;
}
