/**
 * "Lo nuevo de tus artistas": the latest albums and singles (this year and
 * last) of the artists you listen to most, read from their YouTube Music
 * pages. Kept for a few hours, on disk too, so Novedades opens at once.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLibrary } from '@/store/library';
import { cleanArtistName, browse, search, type YtCollection } from './music';

const KEY = 'quartz.news.artists.v1';
const FRESH_MS = 8 * 3600_000;
const ARTISTS = 10;
const PER_ARTIST = 3;

type Kept = { at: number; sig: string; items: YtCollection[] };
let memo: Kept | null = null;

/** Your most played artists (streamed songs count too), then the biggest in your library. */
function topArtists(): string[] {
  const { tracks, remote, plays } = useLibrary.getState();
  const score = new Map<string, { name: string; n: number }>();
  const add = (raw: string, n: number) => {
    const name = cleanArtistName(raw)
      .split(/\s*(?:,|&|feat\.?|ft\.?|\bx\b)\s*/i)[0]
      ?.trim();
    if (!name || /desconocid|unknown|various/i.test(name)) return;
    const k = name.toLowerCase();
    const prev = score.get(k);
    score.set(k, { name: prev?.name ?? name, n: (prev?.n ?? 0) + n });
  };
  for (const t of [...Object.values(tracks), ...Object.values(remote)]) {
    add(t.artist, (plays[t.id]?.count ?? 0) * 3 + (t.source === 'youtube' ? 0 : 1));
  }
  return [...score.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, ARTISTS)
    .map((x) => x.name);
}

const yearOf = (c: YtCollection) => Number(c.subtitle.match(/\b(20\d\d)\b/)?.[1] ?? 0);

async function releasesOf(name: string, since: number, signal: AbortSignal): Promise<YtCollection[]> {
  const hits = await search(name, 'artists', signal);
  const artist = hits.find(
    (x): x is YtCollection =>
      x.kind === 'collection' && x.page === 'artist' && x.title.toLowerCase() === name.toLowerCase(),
  );
  if (!artist) return [];
  const page = await browse(artist.browseId, artist.params, signal);
  const out: YtCollection[] = [];
  for (const s of page.sections) {
    if (!/álbum|album|single|ep\b/i.test(s.title)) continue;
    for (const it of s.items) {
      if (it.kind !== 'collection' || yearOf(it) < since) continue;
      // The artist's page omits its own name: put it back for the card.
      out.push({ ...it, subtitle: `${artist.title} · ${it.subtitle}` });
    }
  }
  return out.sort((a, b) => yearOf(b) - yearOf(a)).slice(0, PER_ARTIST);
}

/** Newest first across artists, each artist's newest leading. */
export async function artistNews(signal: AbortSignal, force = false): Promise<YtCollection[]> {
  const names = topArtists();
  const sig = names.join('|');
  if (!memo) {
    try {
      const raw = await AsyncStorage.getItem(KEY);
      memo = raw ? (JSON.parse(raw) as Kept) : null;
    } catch {
      memo = null;
    }
  }
  if (!force && memo && memo.sig === sig && Date.now() - memo.at < FRESH_MS) return memo.items;
  if (!names.length) return [];

  const since = new Date().getFullYear() - 1;
  // A few at a time: ten artist pages at once would crowd out what you press play on.
  const lists: YtCollection[][] = [];
  for (let i = 0; i < names.length; i += 3) {
    const batch = await Promise.all(
      names.slice(i, i + 3).map((n) => releasesOf(n, since, signal).catch(() => [] as YtCollection[])),
    );
    lists.push(...batch);
  }
  const seen = new Set<string>();
  const items = lists
    .flat()
    .sort((a, b) => yearOf(b) - yearOf(a))
    .filter((c) => !seen.has(c.browseId) && (seen.add(c.browseId), true));
  memo = { at: Date.now(), sig, items };
  void AsyncStorage.setItem(KEY, JSON.stringify(memo)).catch(() => {});
  return items;
}
