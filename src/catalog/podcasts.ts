/**
 * Podcasts: búsqueda en el directorio público de iTunes (sin clave) y lectura directa
 * del feed RSS de cada programa. Los episodios se reproducen como pistas 'stream' y
 * se guarda por dónde ibas en cada uno para retomarlo.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from '@/library/types';
import { trackById, useLibrary } from '@/store/library';
import { usePlayer } from '@/store/player';
import { persistStorage } from '@/store/storage';

export type Podcast = {
  /** Id de iTunes o, si se añadió por URL, un hash del feed. */
  id: string;
  title: string;
  author: string;
  feedUrl: string;
  artwork?: string;
  genre?: string;
};

export type Episode = {
  guid: string;
  title: string;
  url: string;
  mime?: string;
  duration: number;
  publishedAt?: number;
  description?: string;
  artwork?: string;
  link?: string;
};

type ItunesHit = {
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  feedUrl?: string;
  artworkUrl600?: string;
  artworkUrl100?: string;
  primaryGenreName?: string;
};

export async function searchPodcasts(query: string, signal?: AbortSignal): Promise<Podcast[]> {
  const q = query.trim();
  if (!q) return [];
  const p = new URLSearchParams({ media: 'podcast', entity: 'podcast', term: q, limit: '30' });
  const res = await fetchWithin(`https://itunes.apple.com/search?${p}`, 10000, signal);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { results?: ItunesHit[] };
  return (data.results ?? [])
    .filter((h) => h.feedUrl && h.collectionName)
    .map((h) => ({
      id: String(h.collectionId ?? hashId(h.feedUrl!)),
      title: h.collectionName!,
      author: h.artistName ?? '',
      feedUrl: h.feedUrl!,
      artwork: h.artworkUrl600 ?? h.artworkUrl100,
      genre: h.primaryGenreName,
    }));
}

/** Los más populares de un país según el RSS de Apple (solo ids), resueltos con lookup. */
/** fetch con límite de tiempo, que además respeta la cancelación de quien llama. */
async function fetchWithin(url: string, ms: number, signal?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** Categorías para explorar sin escribir: cada una es una búsqueda en el directorio de Apple. */
export const PODCAST_GENRES = [
  'Noticias',
  'Comedia',
  'Historia',
  'Tecnología',
  'Ciencia',
  'True crime',
  'Deportes',
  'Música',
  'Negocios',
  'Salud',
];

/**
 * Los más escuchados del país. El ranking de Apple a veces tarda o no responde: en ese caso
 * se arma una lista con búsquedas populares, y siempre queda la última buena en caché.
 */
export async function topPodcasts(country = 'mx', signal?: AbortSignal): Promise<Podcast[]> {
  try {
    const list = await rankedPodcasts(country, signal);
    if (list.length) {
      usePodcasts.setState({ top: { country, at: Date.now(), list } });
      return list;
    }
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  const cached = usePodcasts.getState().top;
  if (cached?.country === country && cached.list.length) return cached.list;
  const groups = await Promise.allSettled(
    ['podcast', 'noticias', 'comedia', 'historia'].map((q) => searchPodcasts(q, signal)),
  );
  const seen = new Set<string>();
  const merged: Podcast[] = [];
  for (let i = 0; i < 10; i++)
    for (const g of groups)
      if (g.status === 'fulfilled' && g.value[i] && !seen.has(g.value[i].id)) {
        seen.add(g.value[i].id);
        merged.push(g.value[i]);
      }
  if (!merged.length) throw new Error('Sin conexión');
  return merged;
}

async function rankedPodcasts(country: string, signal?: AbortSignal): Promise<Podcast[]> {
  const res = await fetchWithin(
    `https://rss.marketingtools.apple.com/api/v2/${country}/podcasts/top/30/podcasts.json`,
    7000,
    signal,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { feed?: { results?: { id: string }[] } };
  const ids = (data.feed?.results ?? []).map((r) => r.id).filter(Boolean);
  if (!ids.length) return [];
  const look = await fetchWithin(`https://itunes.apple.com/lookup?id=${ids.join(',')}&entity=podcast`, 8000, signal);
  if (!look.ok) throw new Error(`HTTP ${look.status}`);
  const found = (await look.json()) as { results?: ItunesHit[] };
  const byId = new Map((found.results ?? []).map((h) => [String(h.collectionId), h]));
  return ids
    .map((id) => byId.get(id))
    .filter((h): h is ItunesHit => !!h?.feedUrl && !!h.collectionName)
    .map((h) => ({
      id: String(h.collectionId),
      title: h.collectionName!,
      author: h.artistName ?? '',
      feedUrl: h.feedUrl!,
      artwork: h.artworkUrl600 ?? h.artworkUrl100,
      genre: h.primaryGenreName,
    }));
}

/* ───────── RSS ───────── */

function hashId(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .trim();
}

const stripHtml = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

function tag(xml: string, name: string): string | undefined {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? decode(m[1]) : undefined;
}

function attr(xml: string, name: string, attribute: string): string | undefined {
  const m = new RegExp(`<${name}\\s[^>]*${attribute}\\s*=\\s*["']([^"']+)["']`, 'i').exec(xml);
  return m ? decode(m[1]) : undefined;
}

/** "01:02:03", "62:03" o "3723" → segundos. */
function seconds(s: string | undefined): number {
  if (!s) return 0;
  const parts = s.trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export type Feed = { podcast: Podcast; episodes: Episode[] };

export async function loadFeed(p: Pick<Podcast, 'feedUrl'> & Partial<Podcast>, signal?: AbortSignal): Promise<Feed> {
  const res = await fetch(p.feedUrl, { signal, headers: { 'User-Agent': 'QuartzPlayer/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const channel = xml.split(/<item[\s>]/i)[0];
  const artwork = attr(channel, 'itunes:image', 'href') ?? tag(tag(channel, 'image') ?? '', 'url') ?? p.artwork;
  const podcast: Podcast = {
    id: p.id ?? hashId(p.feedUrl),
    title: p.title ?? tag(channel, 'title') ?? 'Podcast',
    author: p.author ?? tag(channel, 'itunes:author') ?? '',
    feedUrl: p.feedUrl,
    artwork,
    genre: p.genre,
  };
  const episodes: Episode[] = [];
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  for (const item of items) {
    const url = attr(item, 'enclosure', 'url');
    if (!url) continue;
    const title = tag(item, 'title') ?? 'Episodio';
    const date = Date.parse(tag(item, 'pubDate') ?? '');
    const desc = tag(item, 'itunes:summary') ?? tag(item, 'description');
    episodes.push({
      guid: tag(item, 'guid') ?? url,
      title,
      url,
      mime: attr(item, 'enclosure', 'type'),
      duration: seconds(tag(item, 'itunes:duration')),
      publishedAt: Number.isNaN(date) ? undefined : date,
      description: desc ? stripHtml(desc).slice(0, 600) : undefined,
      artwork: attr(item, 'itunes:image', 'href') ?? artwork,
      link: tag(item, 'link'),
    });
  }
  episodes.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return { podcast, episodes };
}

/* ───────── suscripciones y progreso ───────── */

type PodcastStore = {
  subs: Podcast[];
  /** Última lista de los más escuchados que llegó bien, para abrir sin esperar. */
  top?: { country: string; at: number; list: Podcast[] };
  /** Por dónde ibas en cada episodio (id de pista → segundos). */
  progress: Record<string, number>;
  /** Episodios terminados (id de pista → ms). */
  finished: Record<string, number>;
  subscribe: (p: Podcast) => void;
  unsubscribe: (id: string) => void;
  saveProgress: (trackId: string, sec: number, duration: number) => void;
};

export const usePodcasts = create<PodcastStore>()(
  persist(
    (set) => ({
      subs: [],
      top: undefined,
      progress: {},
      finished: {},
      subscribe: (p) => set((s) => (s.subs.some((x) => x.id === p.id) ? s : { subs: [p, ...s.subs] })),
      unsubscribe: (id) => set((s) => ({ subs: s.subs.filter((x) => x.id !== id) })),
      saveProgress: (trackId, sec, duration) =>
        set((s) => {
          const progress = { ...s.progress };
          const finished = { ...s.finished };
          if (duration > 0 && sec > duration - 30) {
            delete progress[trackId];
            finished[trackId] = Date.now();
          } else if (sec > 15) progress[trackId] = Math.floor(sec);
          else return s;
          return { progress, finished };
        }),
    }),
    { name: 'quartz.podcasts', storage: persistStorage() },
  ),
);

export const episodeTrackId = (podcast: Podcast, e: Episode) => `pod:${podcast.id}:${hashId(e.guid)}`;

export function episodeToTrack(podcast: Podcast, e: Episode): Track {
  return {
    id: episodeTrackId(podcast, e),
    uri: e.url,
    filename: '',
    folder: '',
    title: e.title,
    artist: podcast.author || podcast.title,
    album: podcast.title,
    genre: 'Podcast',
    duration: e.duration,
    format: { codec: /mpeg|mp3/i.test(e.mime ?? '') ? 'MP3' : /aac|mp4|m4a/i.test(e.mime ?? '') ? 'AAC' : 'UNKNOWN' },
    artwork: e.artwork ?? podcast.artwork,
    addedAt: Date.now(),
    mtime: 0,
    source: 'stream',
    stream: { kind: 'podcast', pageUrl: e.link, feedUrl: podcast.feedUrl, publishedAt: e.publishedAt },
  };
}

/** Guarda los episodios como pistas y devuelve sus ids en el mismo orden. */
export function rememberEpisodes(podcast: Podcast, episodes: Episode[]): string[] {
  const tracks = episodes.map((e) => episodeToTrack(podcast, e));
  useLibrary.getState().addRemote(tracks);
  return tracks.map((t) => t.id);
}

export const isPodcast = (t: Track | undefined) => t?.source === 'stream' && t.stream?.kind === 'podcast';

/* Guarda por dónde vas en el episodio que suena (resumeAt ya llega espaciado desde el motor). */
let lastSaved = 0;
usePlayer.subscribe((s, prev) => {
  if (s.resumeAt === prev.resumeAt && s.playing === prev.playing) return;
  const id = s.queue[s.index];
  if (!id?.startsWith('pod:')) return;
  const now = Date.now();
  if (s.playing && now - lastSaved < 5000) return;
  lastSaved = now;
  const t = trackById(useLibrary.getState(), id);
  usePodcasts.getState().saveProgress(id, s.resumeAt, s.duration || t?.duration || 0);
});

/** Segundo en el que retomar un episodio (0 si es nuevo o ya lo terminaste). */
export function podcastResumeAt(trackId: string): number {
  if (!trackId.startsWith('pod:')) return 0;
  return usePodcasts.getState().progress[trackId] ?? 0;
}
