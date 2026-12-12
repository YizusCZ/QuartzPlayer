/**
 * Radio por internet con radio-browser.info: directorio público, libre y sin clave
 * de más de 50 000 emisoras. Cada emisora se reproduce como una pista 'stream' (su URL
 * directa) guardada en `remote`, así funcionan cola, favoritos y pantalla de bloqueo.
 */
import type { Codec, Track } from '@/library/types';
import { useLibrary } from '@/store/library';

export type Station = {
  uuid: string;
  name: string;
  url: string;
  homepage?: string;
  favicon?: string;
  country?: string;
  countryCode?: string;
  tags: string[];
  codec?: string;
  bitrate?: number;
  votes: number;
};

type RawStation = {
  stationuuid: string;
  name: string;
  url: string;
  url_resolved?: string;
  homepage?: string;
  favicon?: string;
  country?: string;
  countrycode?: string;
  tags?: string;
  codec?: string;
  bitrate?: number;
  votes?: number;
  lastcheckok?: number;
};

/** Espejos oficiales; "all" reparte por DNS y los demás son el respaldo. */
const HOSTS = [
  'https://all.api.radio-browser.info',
  'https://de1.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
  'https://at1.api.radio-browser.info',
];
let hostIndex = 0;
const HEADERS = { 'User-Agent': 'QuartzPlayer/1.0' };

async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < HOSTS.length; i++) {
    const host = HOSTS[(hostIndex + i) % HOSTS.length];
    try {
      const res = await fetch(`${host}/json/${path}`, { headers: HEADERS, signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      hostIndex = (hostIndex + i) % HOSTS.length;
      return (await res.json()) as T;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('radio-browser no respondió');
}

function toStation(r: RawStation): Station | null {
  const url = (r.url_resolved || r.url || '').trim();
  if (!r.stationuuid || !/^https?:\/\//i.test(url)) return null;
  return {
    uuid: r.stationuuid,
    name: r.name.trim() || 'Emisora sin nombre',
    // Muchas emisoras solo sirven http: plugins/withNetworkExtras.js permite tráfico en claro.
    url,
    homepage: r.homepage || undefined,
    favicon: /^https?:\/\//.test(r.favicon ?? '') ? r.favicon : undefined,
    country: r.country || undefined,
    countryCode: r.countrycode || undefined,
    tags: (r.tags ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 4),
    codec: r.codec || undefined,
    bitrate: r.bitrate || undefined,
    votes: r.votes ?? 0,
  };
}

const list = (raw: RawStation[]) =>
  raw
    .filter((r) => r.lastcheckok !== 0)
    .map(toStation)
    .filter((s): s is Station => !!s);

const COMMON = 'hidebroken=true&order=clickcount&reverse=true';

/** Búsqueda por nombre (o por género si empieza por "#"). */
export async function searchStations(query: string, signal?: AbortSignal): Promise<Station[]> {
  const q = query.trim();
  if (!q) return [];
  const byTag = q.startsWith('#');
  const p = new URLSearchParams({ limit: '60' });
  p.set(byTag ? 'tag' : 'name', byTag ? q.slice(1) : q);
  return list(await api<RawStation[]>(`stations/search?${p}&${COMMON}`, signal));
}

/** Las más escuchadas de un país (código ISO de dos letras). */
export async function stationsByCountry(code: string, signal?: AbortSignal): Promise<Station[]> {
  const p = new URLSearchParams({ countrycode: code.toUpperCase(), limit: '60' });
  return list(await api<RawStation[]>(`stations/search?${p}&${COMMON}`, signal));
}

/** Las más escuchadas de un género. */
export async function stationsByTag(tag: string, signal?: AbortSignal): Promise<Station[]> {
  const p = new URLSearchParams({ tag, tagExact: 'true', limit: '60' });
  return list(await api<RawStation[]>(`stations/search?${p}&${COMMON}`, signal));
}

/** Las más escuchadas del mundo. */
export async function topStations(signal?: AbortSignal): Promise<Station[]> {
  return list(await api<RawStation[]>('stations/topclick/60?hidebroken=true', signal));
}

/** radio-browser pide avisar de cada escucha para ordenar su directorio. */
function countClick(uuid: string) {
  void api(`url/${encodeURIComponent(uuid)}`).catch(() => undefined);
}

export const GENRES = [
  'pop',
  'rock',
  'latin',
  'reggaeton',
  'salsa',
  'jazz',
  'classical',
  'electronic',
  'hip hop',
  'lofi',
  'news',
  'talk',
];

const CODECS: Record<string, Codec> = { MP3: 'MP3', AAC: 'AAC', 'AAC+': 'AAC', OGG: 'OGG', OPUS: 'OPUS', FLAC: 'FLAC' };

export const stationTrackId = (uuid: string) => `radio:${uuid}`;

export function stationToTrack(s: Station): Track {
  return {
    id: stationTrackId(s.uuid),
    uri: s.url,
    filename: '',
    folder: '',
    title: s.name,
    artist: [s.country, s.tags.slice(0, 2).join(', ')].filter(Boolean).join(' · ') || 'Radio por internet',
    album: 'Radio',
    genre: s.tags[0],
    duration: 0,
    format: { codec: CODECS[(s.codec ?? '').toUpperCase()] ?? 'UNKNOWN', bitrate: s.bitrate },
    artwork: s.favicon,
    addedAt: Date.now(),
    mtime: 0,
    source: 'stream',
    stream: { kind: 'radio', pageUrl: s.homepage },
  };
}

/** Guarda la emisora como pista y devuelve su id, listo para Player.playTracks. */
export function rememberStation(s: Station): string {
  const t = stationToTrack(s);
  useLibrary.getState().addRemote([t]);
  countClick(s.uuid);
  return t.id;
}

export const isRadio = (t: Track | undefined) => t?.source === 'stream' && t.stream?.kind === 'radio';
