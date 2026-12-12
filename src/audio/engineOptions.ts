/**
 * Opciones del motor y de la salida de audio, como en los reproductores de
 * escritorio: salida en coma flotante, búfer, mono, saltar silencios, qué
 * hacer cuando suena otra app y cómo reaccionar a los auriculares.
 */
import { setAudioModeAsync } from 'expo-audio';
import { AudioDsp } from '../../modules/audio-dsp';
import { useAudioRoute } from '@/audio/route';
import { usePlayer } from '@/store/player';
import { useSettings } from '@/store/settings';

const BUFFER = { short: 0, normal: 1, long: 2 } as const;
const FOCUS = { pause: 'doNotMix', duck: 'duckOthers', mix: 'mixWithOthers' } as const;
const HEADSET = new Set(['wired', 'bluetooth', 'ble', 'usb', 'hearing']);

function hydrated(): Promise<void> {
  if (useSettings.persist.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    const off = useSettings.persist.onFinishHydration(() => {
      off();
      resolve();
    });
    // Never hold the player back for long.
    setTimeout(resolve, 1500);
  });
}

/** Antes de crear el reproductor: lo que solo se lee al construirlo. */
export async function prepareEngine() {
  await hydrated();
  const s = useSettings.getState();
  AudioDsp.configureEngine(s.floatOutput, BUFFER[s.audioBuffer] ?? 1);
}

export function audioModeFor(focus: 'pause' | 'duck' | 'mix') {
  return {
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: FOCUS[focus] ?? 'doNotMix',
  } as const;
}

let started = false;

/** Después de crearlo: aplica las opciones en vivo y las sigue. */
export function startEngineOptions(player: object) {
  if (started) return;
  started = true;
  const apply = () => {
    const s = useSettings.getState();
    AudioDsp.setMono(s.monoAudio);
    void AudioDsp.setPlayerOptions(player, s.skipSilence, s.pauseOnUnplug);
  };
  apply();
  useSettings.subscribe((s, prev) => {
    if (s.monoAudio !== prev.monoAudio || s.skipSilence !== prev.skipSilence || s.pauseOnUnplug !== prev.pauseOnUnplug)
      apply();
    if (s.audioFocus !== prev.audioFocus) void setAudioModeAsync(audioModeFor(s.audioFocus)).catch(() => {});
  });

  // Reanudar al conectar: solo si la música se cortó al desconectar los auriculares.
  let lastPlayingAt = 0;
  let pausedByUnplug = 0;
  usePlayer.subscribe((s) => {
    if (s.playing) lastPlayingAt = Date.now();
  });
  let prevKind = useAudioRoute.getState().route?.kind;
  useAudioRoute.subscribe(({ route }) => {
    const kind = route?.kind;
    if (kind === prevKind) return;
    const was = prevKind;
    prevKind = kind;
    const now = Date.now();
    if (was && HEADSET.has(was) && kind === 'speaker') {
      if (now - lastPlayingAt < 4000) pausedByUnplug = now;
      return;
    }
    if (kind && HEADSET.has(kind) && pausedByUnplug && now - pausedByUnplug < 30 * 60_000) {
      pausedByUnplug = 0;
      if (useSettings.getState().resumeOnConnect && !usePlayer.getState().playing) {
        // A moment for the new output to settle before the music starts on it.
        setTimeout(() => {
          void import('@/audio/engine').then(({ Player }) => {
            if (!usePlayer.getState().playing) Player.toggle();
          });
        }, 900);
      }
    }
  });
}
