import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type PrepareResult =
  | {
      ok: true;
      stemAware: boolean;
      bpmA: number;
      bpmB: number;
      beatmatched: boolean;
      renderMs: number;
      separateMs: number;
      decodeMs: number;
      /** Carga del modelo (se abre en cada transición y se libera). */
      loadMs: number;
      totalMs: number;
      /** Segundo de B donde sigue tras la transición. */
      bResume: number;
      sampleRate: number;
    }
  | { ok: false; reason: string };

/** Fases del empalme (native/quartz-stems/src/splice.rs). */
export const SplicePhase = { idle: 0, searchA: 1, play: 2, waitB: 3, done: 4, failed: 5 } as const;

type Native = {
  available: boolean;
  isModelLoaded(): boolean;
  loadModel(dir: string): Promise<string | null>;
  prepare(aUri: string, bUri: string): Promise<PrepareResult>;
  arm(player: object, aUri: string): Promise<boolean>;
  cancel(): Promise<boolean>;
  phase(): number;
  addListener(event: 'onCommitted', cb: (e: { bUri: string; offset: number }) => void): EventSubscription;
  addListener(event: 'onStemsState', cb: (e: { phase: number }) => void): EventSubscription;
};

const native = requireOptionalNativeModule<Native>('QuartzStems');

/** Transiciones stem-aware (Android): separación Spleeter + empalme en ExoPlayer. */
export const QuartzStems = {
  available: !!native?.available,
  isModelLoaded: () => !!native?.isModelLoaded(),
  /** Null si cargó; si no, el error. */
  loadModel: (dir: string) => (native ? native.loadModel(dir) : Promise.resolve('no disponible')),
  prepare: (aUri: string, bUri: string): Promise<PrepareResult> =>
    native ? native.prepare(aUri, bUri) : Promise.resolve({ ok: false, reason: 'native' }),
  arm: (player: object, aUri: string) => (native ? native.arm(player, aUri) : Promise.resolve(false)),
  cancel: () => (native ? native.cancel().catch(() => false) : Promise.resolve(false)),
  phase: () => native?.phase() ?? 0,
  onCommitted: (cb: (e: { bUri: string; offset: number }) => void) => native?.addListener('onCommitted', cb),
  onState: (cb: (e: { phase: number }) => void) => native?.addListener('onStemsState', cb),
};
