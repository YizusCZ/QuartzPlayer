/**
 * Enviar la música a otro dispositivo de la red: Chromecast (y altavoces o televisores
 * con Google Cast) o renderizadores DLNA/UPnP. Mientras se envía, el teléfono calla y
 * hace de control remoto: la cola, los botones y la barra de progreso siguen igual.
 */
import { create } from 'zustand';
import { castStatus, isCasting, setCastSink, type CastSink } from '@/audio/engine';
import type { Codec, Track } from '@/library/types';
import { useUI } from '@/store/ui';
import { QuartzCast, type CastRoute } from '../../modules/quartz-cast';
import { describe, Dlna, type DlnaDevice } from './dlna';

export type CastDevice =
  | { kind: 'chromecast'; id: string; name: string; detail: string }
  | { kind: 'dlna'; id: string; name: string; detail: string; device: DlnaDevice };

type CastStore = {
  devices: CastDevice[];
  scanning: boolean;
  /** Dispositivo al que se está enviando (o conectando). */
  target: CastDevice | null;
  status: 'idle' | 'connecting' | 'connected';
  volume: number;
};

export const useCast = create<CastStore>()(() => ({
  devices: [],
  scanning: false,
  target: null,
  status: 'idle',
  volume: 0.6,
}));

export const castAvailable = !!QuartzCast;

const toast = (m: string) => useUI.getState().showToast(m);

const MIME: Partial<Record<Codec, string>> = {
  FLAC: 'audio/flac',
  MP3: 'audio/mpeg',
  AAC: 'audio/mp4',
  ALAC: 'audio/mp4',
  WAV: 'audio/wav',
  AIFF: 'audio/aiff',
  OGG: 'audio/ogg',
  OPUS: 'audio/ogg',
};

function mimeOf(t: Track, uri: string): string {
  if (t.source === 'youtube') return /mime=audio%2Fmp4|itag=140/.test(uri) ? 'audio/mp4' : 'audio/webm';
  return MIME[t.format.codec] ?? 'audio/mpeg';
}

/** Dirección que el dispositivo puede abrir: archivos y streams pasan por el servidor del teléfono. */
function reachable(uri: string, mime: string, direct: boolean): string | null {
  if (direct && /^https?:\/\//.test(uri)) return uri;
  return QuartzCast?.serve(uri, mime) ?? null;
}

function artworkUrl(t: Track): string | undefined {
  const a = t.artwork;
  if (!a) return undefined;
  if (/^https?:\/\//.test(a)) return a;
  return QuartzCast?.serve(a, /\.png$/i.test(a) ? 'image/png' : 'image/jpeg') ?? undefined;
}

/* ───────── búsqueda ───────── */

let chromecastReady = false;

function mergeRoutes(routes: CastRoute[]) {
  const others = useCast.getState().devices.filter((d) => d.kind !== 'chromecast');
  useCast.setState({
    devices: [
      ...routes.map((r) => ({
        kind: 'chromecast' as const,
        id: r.id,
        name: r.name,
        detail: r.description || 'Google Cast',
      })),
      ...others,
    ],
  });
}

let subscribed = false;
function subscribe() {
  if (subscribed || !QuartzCast) return;
  subscribed = true;
  QuartzCast.addListener('onCastDevices', (e) => mergeRoutes(e.devices));
  QuartzCast.addListener('onCastState', (e) => {
    const { target } = useCast.getState();
    if (target?.kind !== 'chromecast') return;
    if (e.state === 'connected') {
      useCast.setState({ status: 'connected' });
      setCastSink(chromecastSink);
      toast(`Enviando a ${e.name ?? target.name}`);
    } else if (e.state === 'failed') {
      useCast.setState({ status: 'idle', target: null });
      toast(`No se pudo conectar con ${target.name}`);
    } else if (e.state === 'disconnected') {
      endCast(false);
    }
  });
  QuartzCast.addListener('onCastStatus', (st) => {
    if (useCast.getState().target?.kind !== 'chromecast' || !isCasting()) return;
    // Chromecast repite el estado "terminó" hasta que llega otra canción: se cuenta una vez por carga.
    const ended = st.ended && ccEndedFor !== ccLoads;
    if (ended) ccEndedFor = ccLoads;
    if (st.error && ccErrorFor !== ccLoads) {
      ccErrorFor = ccLoads;
      toast('El dispositivo no pudo reproducir esta canción');
    }
    castStatus({ ...st, ended });
  });
}

/** Busca dispositivos durante unos segundos (Chromecast sigue apareciendo mientras la hoja esté abierta). */
export async function scanDevices() {
  if (!QuartzCast || useCast.getState().scanning) return;
  subscribe();
  useCast.setState({ scanning: true });
  try {
    if (!chromecastReady) chromecastReady = await QuartzCast.castStart().catch(() => false);
    else mergeRoutes(await QuartzCast.castDevices().catch(() => []));
    const hits = await QuartzCast.discoverUpnp(3500).catch(() => []);
    const found = (await Promise.all(hits.map(describe))).filter((d): d is DlnaDevice => !!d);
    const unique = new Map(found.map((d) => [d.id, d]));
    const chromecasts = useCast.getState().devices.filter((d) => d.kind === 'chromecast');
    useCast.setState({
      devices: [
        ...chromecasts,
        ...[...unique.values()]
          // Un Chromecast también se anuncia por DLNA: se deja solo su versión Cast.
          .filter((d) => !chromecasts.some((c) => c.name === d.name))
          .map((d) => ({ kind: 'dlna' as const, id: d.id, name: d.name, detail: d.model || 'DLNA', device: d })),
      ],
    });
  } finally {
    useCast.setState({ scanning: false });
  }
}

export function stopScan() {
  if (chromecastReady) QuartzCast?.castStopDiscovery();
}

/* ───────── Chromecast ───────── */

let ccLoads = 0;
let ccEndedFor = -1;
let ccErrorFor = -1;

const chromecastSink: CastSink = {
  load(t, uri, autoplay, at) {
    const mime = mimeOf(t, uri);
    // Chromecast abre https por sí mismo; lo demás (archivos, YouTube) pasa por el teléfono.
    const url = reachable(uri, mime, t.source === 'stream');
    if (!url) return toast('Conéctate a la misma red Wi-Fi que el dispositivo');
    ccLoads += 1;
    QuartzCast?.castLoad({
      url,
      mime,
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: artworkUrl(t),
      position: at,
      autoplay,
      live: t.stream?.kind === 'radio',
    });
  },
  play: () => QuartzCast?.castPlay(),
  pause: () => QuartzCast?.castPause(),
  seek: (sec) => QuartzCast?.castSeek(sec),
};

/* ───────── DLNA ───────── */

let poll: ReturnType<typeof setInterval> | null = null;
let dlnaSeen = { playing: false, position: 0, duration: 0, at: 0 };

function dlnaSink(d: DlnaDevice): CastSink {
  let loadSeq = 0;
  const run = (p: Promise<unknown>) => void p.catch(() => toast(`${d.name} no respondió`));
  return {
    load(t, uri, autoplay, at) {
      const seq = ++loadSeq;
      const mime = mimeOf(t, uri);
      // Muchos televisores no abren https: todo pasa por el servidor local en http.
      const url = reachable(uri, mime, false);
      if (!url) return toast('Conéctate a la misma red Wi-Fi que el dispositivo');
      dlnaSeen = { playing: false, position: at, duration: t.duration, at: Date.now() };
      run(
        (async () => {
          await Dlna.load(d, { url, mime, title: t.title, artist: t.artist, album: t.album, artwork: artworkUrl(t) });
          if (seq !== loadSeq) return;
          if (autoplay) await Dlna.play(d);
          if (at > 1) await Dlna.seek(d, at).catch(() => undefined);
        })(),
      );
    },
    play: () => run(Dlna.play(d)),
    pause: () => run(Dlna.pause(d)),
    seek: (sec) => run(Dlna.seek(d, sec)),
  };
}

function startPolling(d: DlnaDevice) {
  stopPolling();
  let failures = 0;
  poll = setInterval(() => {
    void Dlna.status(d)
      .then((st) => {
        failures = 0;
        const playing = st.state === 'PLAYING';
        const buffering = st.state === 'TRANSITIONING';
        // Terminó: estaba sonando cerca del final y ahora se detuvo.
        const nearEnd = dlnaSeen.duration > 0 && dlnaSeen.position > dlnaSeen.duration - 3;
        const ended = st.state === 'STOPPED' && dlnaSeen.playing && nearEnd;
        dlnaSeen = { playing, position: st.position, duration: st.duration || dlnaSeen.duration, at: dlnaSeen.at };
        castStatus({ position: st.position, duration: st.duration, playing, buffering, ended });
        if (ended) dlnaSeen.playing = false;
      })
      .catch(() => {
        failures += 1;
        if (failures === 5) {
          toast(`Se perdió la conexión con ${d.name}`);
          endCast(false);
        }
      });
  }, 1000);
}

function stopPolling() {
  if (poll) clearInterval(poll);
  poll = null;
}

/* ───────── conectar / desconectar ───────── */

export function connect(device: CastDevice) {
  const { target } = useCast.getState();
  if (target) endCast(true);
  useCast.setState({ target: device, status: 'connecting' });
  if (device.kind === 'chromecast') {
    void (QuartzCast?.castConnect(device.id) ?? Promise.resolve(false)).then((ok) => {
      if (ok) return;
      useCast.setState({ target: null, status: 'idle' });
      toast('Ese dispositivo ya no está disponible');
    });
    return;
  }
  setCastSink(dlnaSink(device.device));
  startPolling(device.device);
  useCast.setState({ status: 'connected' });
  toast(`Enviando a ${device.name}`);
}

/** Deja de enviar; la música sigue en el teléfono desde el mismo punto. */
export function endCast(stopRemote = true) {
  const { target } = useCast.getState();
  stopPolling();
  setCastSink(null);
  useCast.setState({ target: null, status: 'idle' });
  if (!target) return;
  if (target.kind === 'chromecast') {
    if (stopRemote) QuartzCast?.castDisconnect();
  } else if (stopRemote) void Dlna.stop(target.device).catch(() => undefined);
}

export function setCastVolume(v: number) {
  const { target } = useCast.getState();
  useCast.setState({ volume: v });
  if (!target) return;
  if (target.kind === 'chromecast') QuartzCast?.castSetVolume(v);
  else void Dlna.setVolume(target.device, v).catch(() => undefined);
}
