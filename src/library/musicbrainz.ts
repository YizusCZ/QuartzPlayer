/**
 * Corrección de etiquetas con MusicBrainz (base de datos musical abierta) y portadas
 * del Cover Art Archive. Solo cambia los datos que Quartz guarda de la canción;
 * el archivo de audio no se toca.
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { Track } from './types';

const UA = 'QuartzPlayer/1.0 (https://github.com/)';

export type MbCandidate = {
  recordingId: string;
  releaseId?: string;
  title: string;
  artist: string;
  album?: string;
  albumArtist?: string;
  year?: number;
  trackNo?: number;
  discNo?: number;
  duration?: number;
  /** Álbum, sencillo, recopilatorio… */
  kind?: string;
  score: number;
};

type MbArtistCredit = { name: string; joinphrase?: string };
type MbRelease = {
  id: string;
  title: string;
  date?: string;
  status?: string;
  'artist-credit'?: MbArtistCredit[];
  'release-group'?: { 'primary-type'?: string; 'secondary-types'?: string[] };
  media?: { position?: number; track?: { number?: string; position?: number }[] }[];
};
type MbRecording = {
  id: string;
  title: string;
  length?: number;
  score?: number;
  'first-release-date'?: string;
  'artist-credit'?: MbArtistCredit[];
  releases?: MbRelease[];
};

const credit = (c?: MbArtistCredit[]) =>
  (c ?? [])
    .map((a) => `${a.name}${a.joinphrase ?? ''}`)
    .join('')
    .trim();

const KIND: Record<string, string> = { Album: 'Álbum', Single: 'Sencillo', EP: 'EP', Other: 'Otro' };

/** Los álbumes oficiales primero; los recopilatorios y en vivo al final. */
function releaseRank(r: MbRelease): number {
  const g = r['release-group'];
  let rank = 0;
  if (r.status && r.status !== 'Official') rank += 4;
  if (g?.['secondary-types']?.length) rank += 3;
  if (g?.['primary-type'] === 'Album') rank -= 1;
  return rank;
}

const q = (s: string) => `"${s.replace(/["\\]/g, ' ').trim()}"`;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mb<T>(path: string, signal?: AbortSignal): Promise<T> {
  // MusicBrainz limita a una petición por segundo y responde 503 cuando se pasa.
  for (let i = 0; i < 3; i++) {
    const res = await fetch(`https://musicbrainz.org/ws/2/${path}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal,
    });
    if (res.ok) return (await res.json()) as T;
    if (res.status !== 503 && res.status !== 429) throw new Error(`HTTP ${res.status}`);
    await wait(1200 * (i + 1));
  }
  throw new Error('MusicBrainz está ocupado, inténtalo en un momento');
}

/** Candidatos para una canción, del más parecido al menos. */
export async function searchRecordings(
  title: string,
  artist: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<MbCandidate[]> {
  const parts = [`recording:${q(title)}`];
  if (artist.trim()) parts.push(`artist:${q(artist)}`);
  const p = new URLSearchParams({ query: parts.join(' AND '), fmt: 'json', limit: '15' });
  const data = await mb<{ recordings?: MbRecording[] }>(`recording?${p}`, signal);
  const out: MbCandidate[] = [];
  for (const r of data.recordings ?? []) {
    const releases = [...(r.releases ?? [])].sort((a, b) => releaseRank(a) - releaseRank(b));
    const rel = releases[0];
    const medium = rel?.media?.[0];
    const trackNo = Number(medium?.track?.[0]?.number ?? medium?.track?.[0]?.position) || undefined;
    const date = rel?.date || r['first-release-date'];
    const year = date ? Number(date.slice(0, 4)) || undefined : undefined;
    const duration = r.length ? r.length / 1000 : undefined;
    // Una duración muy distinta casi siempre es otra versión (en vivo, remix, edición de radio).
    let score = r.score ?? 0;
    if (duration && durationSec) score -= Math.min(40, Math.abs(duration - durationSec) * 2);
    out.push({
      recordingId: r.id,
      releaseId: rel?.id,
      title: r.title,
      artist: credit(r['artist-credit']),
      album: rel?.title,
      albumArtist: credit(rel?.['artist-credit']) || undefined,
      year,
      trackNo,
      discNo: medium?.position,
      duration,
      kind: KIND[rel?.['release-group']?.['primary-type'] ?? ''] ?? undefined,
      score,
    });
  }
  // Mismo título, artista y álbum: una sola fila.
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      const k = `${c.title}|${c.artist}|${c.album}`.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 8);
}

export const coverArtUrl = (releaseId: string, size: 250 | 500 | 1200 = 500) =>
  `https://coverartarchive.org/release/${releaseId}/front-${size}`;

/** Descarga la portada del lanzamiento a Documents/covers. Null si no tiene. */
export async function downloadCover(releaseId: string): Promise<string | null> {
  try {
    const dir = new Directory(Paths.document, 'covers');
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const file = new File(dir, `mb-${releaseId}.jpg`);
    if (file.exists) return file.uri;
    return (await File.downloadFileAsync(coverArtUrl(releaseId, 1200), file)).uri;
  } catch {
    return null;
  }
}

/** Los campos que cambiarían, para mostrarlos antes de aplicar. */
export function diffTags(t: Track, c: MbCandidate): { field: string; from: string; to: string }[] {
  const rows: { field: string; from: string; to: string }[] = [];
  const add = (field: string, from: unknown, to: unknown) => {
    const a = from == null ? '' : String(from);
    const b = to == null ? '' : String(to);
    if (b && a !== b) rows.push({ field, from: a || '—', to: b });
  };
  add('Título', t.title, c.title);
  add('Artista', t.artist, c.artist);
  add('Álbum', t.album, c.album);
  add('Artista del álbum', t.albumArtist, c.albumArtist);
  add('Año', t.year, c.year);
  add('Pista', t.trackNo, c.trackNo);
  return rows;
}

export function tagPatch(c: MbCandidate): Partial<Track> {
  const patch: Partial<Track> = { title: c.title, artist: c.artist };
  if (c.album) patch.album = c.album;
  if (c.albumArtist) patch.albumArtist = c.albumArtist;
  if (c.year) patch.year = c.year;
  if (c.trackNo) patch.trackNo = c.trackNo;
  if (c.discNo) patch.discNo = c.discNo;
  return patch;
}
