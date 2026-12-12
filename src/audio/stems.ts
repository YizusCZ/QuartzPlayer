/**
 * Transiciones inteligentes (stem-aware) entre canciones locales.
 *
 * A 40 s del final de A se decodifican la cola de A y el inicio de B, se
 * separan en 4 stems (Spleeter, en el teléfono) y se renderiza una transición
 * de 15 s. A 17 s del final se arma el empalme dentro del pipeline de
 * ExoPlayer: sustituye la cola de A por la transición y B entra sin cortes
 * (encolada en el propio reproductor). Si algo no llega a tiempo, la canción
 * termina como siempre.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { create } from 'zustand';
import { QuartzStems, SplicePhase, type PrepareResult } from '../../modules/quartz-stems';
import { useSettings } from '@/store/settings';
import type { Track } from '@/library/types';

const MODEL_URL = 'https://huggingface.co/Best-Practice/spleeter-4stems-onnx/resolve/main';
// `other` no se descarga: Rust lo estima como resto de la mezcla.
const MODEL_FILES = ['vocals', 'drums', 'bass'].map((s) => `${s}.fp16.onnx`);
/** Tamaño aproximado de cada archivo, para la barra de progreso. */
const FILE_MB = 19.7;

/** Se prepara con margen: separar ~34 s de audio en el teléfono tarda varios segundos. */
const PREPARE_AT_S = 45;
const ARM_AT_S = 17.5;
/** Por debajo de esto ya no da tiempo a encontrar el inicio de la cola (15 s). */
const ARM_DEADLINE_S = 15.6;
const MIN_TRACK_S = 45;

type ModelState = 'missing' | 'downloading' | 'loading' | 'ready' | 'error';

export const useStems = create<{
  model: ModelState;
  progress: number;
  error: string | null;
  /** Último resultado, para mostrarlo en Ajustes. */
  last: (PrepareResult & { title?: string }) | null;
  lastPhase: number;
}>(() => ({ model: 'missing', progress: 0, error: null, last: null, lastPhase: 0 }));

const modelDir = () => new Directory(Paths.document, 'models', 'spleeter4');

export function modelOnDisk(): boolean {
  try {
    const dir = modelDir();
    return dir.exists && MODEL_FILES.every((f) => new File(dir, f).exists);
  } catch {
    return false;
  }
}

/** Carga el modelo si ya está descargado (al arrancar, con la opción activa). */
export async function loadStemsModel(): Promise<boolean> {
  if (!QuartzStems.available) {
    useStems.setState({ model: 'error', error: 'Esta versión no incluye el motor nativo' });
    return false;
  }
  if (QuartzStems.isModelLoaded()) {
    useStems.setState({ model: 'ready', error: null });
    return true;
  }
  if (!modelOnDisk()) {
    useStems.setState({ model: 'missing' });
    return false;
  }
  useStems.setState({ model: 'loading', error: null });
  const err = await QuartzStems.loadModel(modelDir().uri);
  useStems.setState(err ? { model: 'error', error: err } : { model: 'ready', error: null });
  return !err;
}

/** Descarga los 4 modelos (~79 MB) y los carga. */
export async function downloadStemsModel(): Promise<void> {
  const dir = modelDir();
  useStems.setState({ model: 'downloading', progress: 0, error: null });
  try {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    for (let i = 0; i < MODEL_FILES.length; i++) {
      const name = MODEL_FILES[i];
      const file = new File(dir, name);
      if (file.exists && (file.size ?? 0) > FILE_MB * 0.9e6) continue;
      if (file.exists) file.delete();
      const tmp = new File(dir, `${name}.part`);
      if (tmp.exists) tmp.delete();
      await File.downloadFileAsync(`${MODEL_URL}/${name}`, tmp);
      tmp.move(file);
      useStems.setState({ progress: (i + 1) / MODEL_FILES.length });
    }
  } catch (e) {
    useStems.setState({ model: 'error', error: `Descarga fallida: ${(e as Error).message}` });
    return;
  }
  await loadStemsModel();
}

export function deleteStemsModel() {
  try {
    const dir = modelDir();
    if (dir.exists) dir.delete();
  } catch {
    // nada que borrar
  }
  useStems.setState({ model: 'missing', progress: 0 });
}

/* ───────── ciclo por canción ───────── */

type Pair = { a: string; b: string };
let pair: Pair | null = null;
let prepared = false;
let armed = false;
let failed = false;

function reset() {
  if (pair || armed) void QuartzStems.cancel();
  pair = null;
  prepared = armed = failed = false;
}

/** Cancela cualquier transición pendiente (seek, salto, cambio de cola, nueva carga). */
export function cancelStems() {
  reset();
}

export type StemsSnapshot = {
  player: object;
  current?: Track;
  next?: Track;
  position: number;
  duration: number;
  playing: boolean;
  /** Salas, juegos, repetir una, temporizador al final, bucle A-B. */
  blocked: boolean;
};

/** Motivos de descarte (Kotlin/Rust) en palabras. */
export function stemsReason(r: string): string {
  const known: Record<string, string> = {
    rate: 'las dos canciones tienen distinta frecuencia de muestreo',
    decodeA: 'no se pudo leer el final de la canción',
    decodeB: 'no se pudo leer la siguiente canción',
    shortA: 'canción demasiado corta',
    shortB: 'la siguiente canción es demasiado corta',
    duration: 'duración desconocida',
    native: 'motor nativo no disponible',
    late: 'no terminó a tiempo',
    splice: 'no encontró el punto de empalme',
  };
  return known[r] ?? r;
}

const eligible = (t?: Track) =>
  !!t && t.source !== 'youtube' && t.source !== 'stream' && (t.duration || 0) >= MIN_TRACK_S;

/** Llamado en cada estado del reproductor (4 por segundo). */
export function stemsTick(s: StemsSnapshot) {
  const on = useSettings.getState().smartTransitions && useStems.getState().model === 'ready';
  const { current: a, next: b } = s;
  if (!on || s.blocked || !eligible(a) || !eligible(b) || s.duration <= 0) {
    if (pair) reset();
    return;
  }
  const left = s.duration - s.position;
  if (pair && (pair.a !== a!.uri || pair.b !== b!.uri || left > PREPARE_AT_S + 3)) reset();
  if (failed || !s.playing) return;

  if (!pair && left <= PREPARE_AT_S && left > ARM_AT_S + 2) {
    pair = { a: a!.uri, b: b!.uri };
    const mine = pair;
    QuartzStems.prepare(a!.uri, b!.uri)
      .then((r) => {
        if (pair !== mine) return;
        useStems.setState({ last: { ...r, title: `${a!.title} → ${b!.title}` } });
        if (r.ok) prepared = true;
        else failed = true;
      })
      .catch((e: Error) => {
        if (pair !== mine) return;
        failed = true;
        useStems.setState({ last: { ok: false, reason: e.message } });
      });
    return;
  }

  if (pair && prepared && !armed && left <= ARM_AT_S) {
    if (left < ARM_DEADLINE_S) {
      failed = true;
      useStems.setState({ last: { ok: false, reason: 'late' } });
      return;
    }
    armed = true;
    void QuartzStems.arm(s.player, a!.uri).then((ok) => {
      if (!ok) failed = true;
    });
  }
}

QuartzStems.onState?.(({ phase }) => {
  useStems.setState({ lastPhase: phase });
  if (phase === SplicePhase.failed) {
    failed = true;
    useStems.setState({ last: { ok: false, reason: 'splice' } });
  }
});

/** El motor registra aquí qué hacer cuando B ya suena tras la transición. */
export function onStemsCommitted(cb: (offset: number) => void) {
  QuartzStems.onCommitted?.(({ offset }) => {
    pair = null;
    prepared = armed = failed = false;
    cb(offset);
  });
}

/** True mientras una transición está preparada o en curso (el motor no debe recargar). */
export function stemsBusy() {
  return armed && !failed;
}
