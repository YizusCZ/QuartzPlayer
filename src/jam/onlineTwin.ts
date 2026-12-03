/**
 * Songs from your phone in a room: everyone streams the same song from
 * YouTube Music, so a local song enters as its YouTube version. One saved
 * from YouTube already knows it; any other is looked up by title, artist and
 * length, and only a clear match counts.
 */
import { savedFromYouTube } from '@/library/deleteTrack';
import type { Track } from '@/library/types';
import { trackById, useLibrary } from '@/store/library';
import { searchSongs, toTrack, type YtSong } from '@/youtube/music';

/** Most songs looked up for one action (a whole library would take minutes). */
const MAX_LOOKUPS = 30;

const twins = new Map<string, string | null>();

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // "(feat. …)", "[Remastered]", "- 2011 Remaster": not part of the song's name.
    .replace(/\s*[([].*?[)\]]\s*/g, ' ')
    .replace(/\s+-\s+.*(remaster|version|edit|mix).*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const firstArtist = (s: string) => fold(s.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\/)\s*/i)[0] ?? s);

function sameSong(t: Track, s: YtSong): boolean {
  const a = fold(t.title);
  const b = fold(s.title);
  if (!a || !b || (a !== b && !(a.length >= 5 && (b.startsWith(a) || a.startsWith(b))))) return false;
  const artist = firstArtist(t.artist);
  const theirs = fold(s.artist ?? '');
  // Unknown artist on the file: the title and length have to carry it.
  const artistOk = !artist || /desconocid|unknown/.test(artist) || theirs.includes(artist) || artist.includes(firstArtist(s.artist ?? ''));
  if (!artistOk) return false;
  return !t.duration || !s.duration || Math.abs(t.duration - s.duration) <= 15;
}

/** The id of `id`'s YouTube version ("yt:…"), adding it to the library; null when there is none. */
export async function onlineId(id: string, signal?: AbortSignal): Promise<string | null> {
  if (id.startsWith('yt:')) return id;
  const hit = twins.get(id);
  if (hit !== undefined) return hit;
  const t = trackById(useLibrary.getState(), id);
  if (!t) return null;
  let found: Track | null = null;
  const saved = savedFromYouTube(t);
  if (saved) {
    found = toTrack({ videoId: saved, title: t.title, artist: t.artist, album: t.album, thumbnail: t.artwork, duration: t.duration });
  } else {
    try {
      const results = await searchSongs(`${t.artist} ${t.title}`, signal);
      const s = results.find((r) => !r.video && sameSong(t, r)) ?? results.find((r) => sameSong(t, r));
      if (s) found = toTrack(s);
    } catch {
      // Offline: try again next time.
      return null;
    }
  }
  if (found) useLibrary.getState().addRemote([found]);
  twins.set(id, found?.id ?? null);
  return found?.id ?? null;
}

/**
 * Every song of `ids` as its YouTube version, in order; the ones without one
 * are left out (`missing` counts them, `skipped` the ones past the limit).
 */
export async function onlineIds(ids: string[]): Promise<{ ids: string[]; missing: number; skipped: number }> {
  const out: (string | null)[] = new Array(ids.length).fill(null);
  let lookups = 0;
  let skipped = 0;
  const todo: number[] = [];
  ids.forEach((id, i) => {
    if (id.startsWith('yt:') || twins.has(id)) out[i] = id.startsWith('yt:') ? id : twins.get(id)!;
    else if (lookups < MAX_LOOKUPS) {
      lookups += 1;
      todo.push(i);
    } else skipped += 1;
  });
  // A few at a time: YouTube throttles a burst.
  for (let k = 0; k < todo.length; k += 4) {
    await Promise.all(
      todo.slice(k, k + 4).map(async (i) => {
        out[i] = await onlineId(ids[i]);
      }),
    );
  }
  const kept = out.filter((x): x is string => !!x);
  return { ids: kept, missing: ids.length - kept.length - skipped, skipped };
}
