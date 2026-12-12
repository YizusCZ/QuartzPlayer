/**
 * Motion artwork & cinematic artist headers ("portadas y artistas en movimiento").
 * Apple Music publishes looping cover videos for albums (square 1:1 and tall 3:4)
 * and looping live-action editorial videos + studio portraits for artists.
 * We resolve them via the public iTunes Search API and public Apple Music web
 * pages — no account, token or tracking involved, and only while `motionArt` is on.
 */
import { useEffect } from 'react';
import type { Track } from '@/library/types';
import { useMedia, type ArtistMedia, type MotionArt } from '@/store/media';
import { useSettings } from '@/store/settings';

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36';
/** "Nothing found" is retried after a week; hits are kept for a month (the URLs are stable). */
const MISS_TTL = 7 * 86_400_000;
const HIT_TTL = 30 * 86_400_000;

export function albumMotionKey(artistRaw?: string, albumRaw?: string, fallbackTitle?: string): string {
  const artist = (artistRaw ?? '').toLowerCase().trim();
  const album = (albumRaw ?? '').toLowerCase().trim();
  return album ? `${artist}\u0000${album}` : `${artist}\u0000\u0000${(fallbackTitle ?? '').toLowerCase().trim()}`;
}

export function motionKey(t: Pick<Track, 'artist' | 'albumArtist' | 'album' | 'title'>): string {
  return albumMotionKey(t.albumArtist ?? t.artist, t.album, t.title);
}

export function primaryArtistName(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s+(?:feat\.?|ft\.?|con|with)\s+.+$/i, '')
    .trim();
}

export function artistMotionKey(artistRaw?: string): string {
  return primaryArtistName(artistRaw).toLowerCase().trim();
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*[([].*?[)\]]\s*/g, ' ') // "(Deluxe Edition)", "[Remastered]"
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function similar(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

type ItunesAlbumHit = {
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  collectionViewUrl?: string;
  artworkUrl100?: string;
};

type ItunesArtistHit = {
  artistId?: number;
  artistName?: string;
  artistLinkUrl?: string;
  artistViewUrl?: string;
};

function cleanAppleUrl(raw: string | undefined, fallbackPath: string): string {
  if (raw && /^https:\/\/music\.apple\.com\//i.test(raw)) {
    return raw.split('?')[0];
  }
  return `https://music.apple.com/us/${fallbackPath}`;
}

function unescapeUrl(u: string | undefined): string | undefined {
  return u?.replace(/\\u002F/g, '/').replace(/&amp;/g, '&');
}

function resolveTemplateArtwork(chunk: string, size = 1080): string | undefined {
  const m = /"url":"(https:[^"]*?mzstatic\.com[^"]*?\{w\}x\{h\}[^"]*?)"/.exec(chunk);
  if (!m) return undefined;
  const raw = unescapeUrl(m[1]);
  if (!raw) return undefined;
  return raw.replace('{w}', String(size)).replace('{h}', String(size)).replace('{c}', 'bb').replace('{f}', 'jpg');
}

function videoOf(chunk: string, kind: string): string | undefined {
  const at = chunk.indexOf(`"${kind}"`);
  if (at < 0) return undefined;
  // The preview frame comes first; the first "video" after the key is ours.
  const m = /"video":"(https:[^"]+?\.m3u8)"/.exec(chunk.slice(at, at + 4500));
  return unescapeUrl(m?.[1]);
}

async function findCollection(
  artist: string,
  album: string | undefined,
  fallbackTitle: string | undefined,
  signal: AbortSignal,
): Promise<{ url: string; artwork?: string } | null> {
  const hasAlbum = !!album && !/^(unknown|desconocido|sencillo)$/i.test(album.trim());
  const want = (hasAlbum ? album : fallbackTitle) ?? '';
  if (!artist && !want) return null;
  const term = encodeURIComponent(`${artist} ${want}`.trim());
  const entity = hasAlbum ? 'album' : 'song';
  const { results } = await getJson<{ results: ItunesAlbumHit[] }>(
    `https://itunes.apple.com/search?entity=${entity}&limit=8&term=${term}`,
    signal,
  );
  const pick =
    results.find((r) => similar(r.artistName ?? '', artist) && similar(r.collectionName ?? '', want)) ??
    results.find((r) => similar(r.collectionName ?? '', want)) ??
    (hasAlbum ? undefined : results.find((r) => similar(r.artistName ?? '', artist)));
  if (!pick?.collectionId) return null;
  const artwork = pick.artworkUrl100?.replace(/\/\d+x\d+bb\./, '/1000x1000bb.');
  return {
    url: cleanAppleUrl(pick.collectionViewUrl, `album/${pick.collectionId}`),
    artwork,
  };
}

async function lookupAlbum(
  artist: string,
  album: string | undefined,
  fallbackTitle: string | undefined,
  signal: AbortSignal,
): Promise<MotionArt | null> {
  const col = await findCollection(artist, album, fallbackTitle, signal);
  if (!col) return null;
  const res = await fetch(col.url, { headers: { 'User-Agent': UA }, signal });
  if (!res.ok) return col.artwork ? { artwork: col.artwork } : null;
  const html = await res.text();
  const square = videoOf(html, 'motionDetailSquare') ?? videoOf(html, 'motionSquareVideo1x1');
  const tall = videoOf(html, 'motionDetailTall') ?? videoOf(html, 'motionTallVideo3x4');
  const artwork = resolveTemplateArtwork(html.slice(0, 35_000), 1000) ?? col.artwork;
  return square || tall || artwork ? { square, tall, artwork } : null;
}

async function findArtistUrl(artist: string, signal: AbortSignal): Promise<string | null> {
  const candidates = [artist];
  const split = artist.split(/\s*[,&/]\s*/)[0]?.trim();
  if (split && split.length >= 2 && split.toLowerCase() !== artist.toLowerCase()) {
    candidates.push(split);
  }

  for (const name of candidates) {
    const term = encodeURIComponent(name);
    const { results } = await getJson<{ results: ItunesArtistHit[] }>(
      `https://itunes.apple.com/search?entity=musicArtist&limit=6&term=${term}`,
      signal,
    );
    // Only the same name: the first hit used to be any artist, and their photo showed up here.
    const hit = results.find((r) => similar(r.artistName ?? '', name));
    if (hit?.artistId) {
      return cleanAppleUrl(hit.artistLinkUrl, `artist/${hit.artistId}`);
    }
    // Fallback for romanized / localized names (e.g. "LUCK LIFE" → Japanese storefront artist id).
    const songs = await getJson<{ results: ItunesArtistHit[] }>(
      `https://itunes.apple.com/search?entity=song&limit=5&term=${term}`,
      signal,
    );
    // A romanized name ("LUCK LIFE") is listed under its own script: accept it only when most
    // of the songs found belong to that one artist.
    const byId = new Map<number, number>();
    for (const r of songs.results) if (r.artistId) byId.set(r.artistId, (byId.get(r.artistId) ?? 0) + 1);
    const [topId, topN] = [...byId.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
    const songHit =
      songs.results.find((r) => similar(r.artistName ?? '', name)) ??
      (topN && topN >= 3 ? songs.results.find((r) => r.artistId === topId) : undefined);
    if (songHit?.artistId) {
      return cleanAppleUrl(songHit.artistViewUrl, `artist/${songHit.artistId}`);
    }
  }
  return null;
}

/**
 * Isolates the artist hero header block in Apple Music's SSR JSON so we never
 * confuse an album shelf's cover art or motion video with the artist's own header.
 */
function extractArtistHeaderSlice(html: string): string {
  const start = Math.max(
    html.indexOf('"artistHeader"'),
    html.indexOf('"musicVisualHeader"'),
    html.indexOf('"serialized-server-data"'),
  );
  if (start < 0) return html.slice(0, 25_000);
  const rest = html.slice(start, start + 40_000);
  const shelfCut = [
    rest.indexOf('"topSongs"'),
    rest.indexOf('"pinnedLeadingItem"'),
    rest.indexOf('"latestRelease"'),
    rest.indexOf('"fullAlbums"'),
  ].filter((i) => i > 200);
  const end = shelfCut.length ? Math.min(...shelfCut) : 22_000;
  return rest.slice(0, end);
}

async function lookupArtist(artist: string, signal: AbortSignal): Promise<ArtistMedia | null> {
  const url = await findArtistUrl(artist, signal);
  if (!url) return null;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal });
  if (!res.ok) return null;
  const html = await res.text();

  // Artist-only editorial video keys (never appear on album shelves).
  const artistTall =
    videoOf(html, 'motionArtistFullscreen16x9') ??
    videoOf(html, 'motionArtistTall3x4') ??
    videoOf(html, 'motionArtistSquare1x1');
  const artistWide = videoOf(html, 'motionArtistWide16x9');

  const headerSlice = extractArtistHeaderSlice(html);
  const headerMotion =
    artistTall ?? videoOf(headerSlice, 'motionDetailTall') ?? videoOf(headerSlice, 'motionDetailSquare') ?? artistWide;
  const artwork = resolveTemplateArtwork(headerSlice, 1080);

  return headerMotion || artistWide || artwork ? { video: headerMotion, wideVideo: artistWide, artwork } : null;
}

const inflight = new Set<string>();
const backgroundQueue: (() => Promise<void>)[] = [];
let activeBg = 0;
const MAX_BG_CONCURRENT = 2;

function pumpQueue() {
  while (activeBg < MAX_BG_CONCURRENT && backgroundQueue.length > 0) {
    const job = backgroundQueue.shift()!;
    activeBg += 1;
    void job().finally(() => {
      activeBg -= 1;
      pumpQueue();
    });
  }
}

function enqueueBg(fn: () => Promise<void>) {
  if (backgroundQueue.length > 24) backgroundQueue.shift();
  backgroundQueue.push(fn);
  pumpQueue();
}

/** Looks an album's motion artwork up once (cached), if the setting allows it. */
export async function ensureAlbumMotion(artistRaw?: string, albumRaw?: string, fallbackTitle?: string): Promise<void> {
  if (!useSettings.getState().motionArt) return;
  const artist = primaryArtistName(artistRaw);
  const key = albumMotionKey(artistRaw, albumRaw, fallbackTitle);
  if (!key.replace(/\u0000/g, '')) return;
  const hit = useMedia.getState().motion[key];
  if (hit && Date.now() - hit.at < (hit.art ? HIT_TTL : MISS_TTL)) return;
  const lock = `album:${key}`;
  if (inflight.has(lock)) return;
  inflight.add(lock);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    useMedia.getState().setMotion(key, await lookupAlbum(artist, albumRaw, fallbackTitle, ctrl.signal));
  } catch {
    // offline or blocked: try again next time
  } finally {
    clearTimeout(timer);
    inflight.delete(lock);
  }
}

/** Looks the track's motion artwork up once (cached), if the setting allows it. */
export async function ensureMotion(t: Track): Promise<void> {
  return ensureAlbumMotion(t.albumArtist ?? t.artist, t.album, t.title);
}

/** Looks an artist's cinematic video & studio portrait up once (cached), if `motionArt` is enabled. */
export async function ensureArtistMedia(artistRaw?: string): Promise<void> {
  if (!useSettings.getState().motionArt) return;
  const artist = primaryArtistName(artistRaw);
  const key = artistMotionKey(artistRaw);
  if (!key || /^(unknown|desconocido|artista desconocido|youtube|varios artistas|various artists)$/i.test(key)) {
    return;
  }
  const hit = useMedia.getState().artists?.[key];
  if (hit && Date.now() - hit.at < (hit.media ? HIT_TTL : MISS_TTL)) return;
  const lock = `artist:${key}`;
  if (inflight.has(lock)) return;
  inflight.add(lock);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    useMedia.getState().setArtist(key, await lookupArtist(artist, ctrl.signal));
  } catch {
    // offline or blocked: retry next session
  } finally {
    clearTimeout(timer);
    inflight.delete(lock);
  }
}

/** The track's motion artwork, fetching it in the background when missing. Your own cover wins over it. */
export function useMotionArt(t: Track | undefined): MotionArt | null {
  const enabled = useSettings((s) => s.motionArt) && !t?.customArtwork;
  const key = t ? motionKey(t) : '';
  const art = useMedia((s) => (key ? (s.motion[key]?.art ?? null) : null));
  useEffect(() => {
    if (enabled && t) void ensureMotion(t);
  }, [enabled, t]);
  return enabled ? art : null;
}

/** Album motion artwork by artist + album name (used on both local and YouTube Music album pages). */
export function useAlbumMotion(
  artist: string | undefined,
  album: string | undefined,
  options?: { customArtwork?: string; fallbackTitle?: string; background?: boolean },
): MotionArt | null {
  const enabled = useSettings((s) => s.motionArt) && !options?.customArtwork;
  const key = artist || album ? albumMotionKey(artist, album, options?.fallbackTitle) : '';
  const art = useMedia((s) => (key ? (s.motion[key]?.art ?? null) : null));
  const bg = options?.background ?? false;
  useEffect(() => {
    if (!enabled || !key) return;
    if (bg) enqueueBg(() => ensureAlbumMotion(artist, album, options?.fallbackTitle));
    else void ensureAlbumMotion(artist, album, options?.fallbackTitle);
  }, [enabled, key, artist, album, options?.fallbackTitle, bg]);
  return enabled ? art : null;
}

/** Artist cinematic video + studio portrait, fetched with priority on detail screens or throttled in lists. */
export function useArtistMedia(artist: string | undefined, options?: { background?: boolean }): ArtistMedia | null {
  const enabled = useSettings((s) => s.motionArt);
  const key = artist ? artistMotionKey(artist) : '';
  const media = useMedia((s) => (key ? (s.artists?.[key]?.media ?? null) : null));
  const bg = options?.background ?? false;
  useEffect(() => {
    if (!enabled || !key) return;
    if (bg) enqueueBg(() => ensureArtistMedia(artist));
    else void ensureArtistMedia(artist);
  }, [enabled, key, artist, bg]);
  return enabled ? media : null;
}
