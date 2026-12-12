/**
 * Abrir en Quartz lo que se comparte desde otra app: una canción de Spotify, Deezer,
 * Apple Music, SoundCloud o YouTube suena al momento (buscando su versión en YouTube
 * Music, o tu archivo si ya la tienes); una lista o un álbum se importa.
 */
import { Player } from '@/audio/engine';
import { matchLocalTrack } from '@/lib/unifiedCatalog';
import { useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import { fetchSongDetails, searchSongs, toTrack, type YtSong } from '@/youtube/music';
import { QuartzCast } from '../../modules/quartz-cast';
import { detectLink, resolveShort } from './importSources';
import { importPlaylist } from './playlistImport';

type SongLink =
  | { kind: 'youtube'; videoId: string }
  | { kind: 'spotify'; id: string }
  | { kind: 'deezer'; id: string }
  | { kind: 'apple'; id: string }
  | { kind: 'soundcloud'; url: string };

type SongInfo = { title: string; artist: string; duration?: number };

const toast = (m: string) => useUI.getState().showToast(m);

export function detectSong(input: string): SongLink | null {
  const raw = input.trim();
  const spUri = /spotify:track:([A-Za-z0-9]+)/.exec(raw);
  if (spUri) return { kind: 'spotify', id: spUri[1] };
  const text = /https?:\/\/\S+/.exec(raw)?.[0];
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\.|^m\./, '');
  const path = url.pathname;
  if (host === 'youtu.be') {
    const id = path.slice(1).split('/')[0];
    return id ? { kind: 'youtube', videoId: id } : null;
  }
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    const v = url.searchParams.get('v') ?? /\/shorts\/([\w-]{11})/.exec(path)?.[1];
    return v ? { kind: 'youtube', videoId: v } : null;
  }
  if (host === 'open.spotify.com') {
    const m = /\/track\/([A-Za-z0-9]+)/.exec(path);
    return m ? { kind: 'spotify', id: m[1] } : null;
  }
  if (host === 'deezer.com') {
    const m = /\/track\/(\d+)/.exec(path);
    return m ? { kind: 'deezer', id: m[1] } : null;
  }
  if (host === 'music.apple.com' || host === 'itunes.apple.com') {
    const i = url.searchParams.get('i') ?? /\/song\/[^/]+\/(\d+)/.exec(path)?.[1];
    return i ? { kind: 'apple', id: i } : null;
  }
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
    // "/usuario/cancion" (no listas "/sets/").
    if (host === 'on.soundcloud.com' || /^\/[^/]+\/[^/]+\/?$/.test(path)) return { kind: 'soundcloud', url: text };
  }
  return null;
}

const UA = {
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36',
};

async function songInfo(link: Exclude<SongLink, { kind: 'youtube' }>, signal?: AbortSignal): Promise<SongInfo> {
  switch (link.kind) {
    case 'spotify': {
      const html = await (
        await fetch(`https://open.spotify.com/embed/track/${link.id}`, { headers: UA, signal })
      ).text();
      const data = /<script id="__NEXT_DATA__" type="application\/json">(.+?)<\/script>/s.exec(html)?.[1];
      const e = data ? JSON.parse(data)?.props?.pageProps?.state?.data?.entity : null;
      if (!e?.name && !e?.title) throw new Error('Spotify no mostró esta canción');
      const artists = (e.artists as { name?: string }[] | undefined)?.map((a) => a.name).filter(Boolean) ?? [];
      return {
        title: e.name ?? e.title,
        artist: artists.join(', ') || (e.subtitle ?? ''),
        duration: e.duration ? Math.round(e.duration / 1000) : undefined,
      };
    }
    case 'deezer': {
      const t = await (await fetch(`https://api.deezer.com/track/${link.id}`, { signal })).json();
      if (!t?.title) throw new Error('Deezer no encontró esta canción');
      return { title: t.title, artist: t.artist?.name ?? '', duration: t.duration };
    }
    case 'apple': {
      const r = await (await fetch(`https://itunes.apple.com/lookup?id=${link.id}&entity=song`, { signal })).json();
      const t = (
        r?.results as { trackName?: string; artistName?: string; trackTimeMillis?: number }[] | undefined
      )?.find((x) => x.trackName);
      if (!t) throw new Error('Apple Music no encontró esta canción');
      return {
        title: t.trackName!,
        artist: t.artistName ?? '',
        duration: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : undefined,
      };
    }
    case 'soundcloud': {
      const o = await (
        await fetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(link.url)}`, { signal })
      ).json();
      const full = (o?.title as string | undefined) ?? '';
      // "Canción by Artista"
      const m = /^(.*)\s+by\s+(.+)$/.exec(full);
      if (!full) throw new Error('SoundCloud no encontró esta canción');
      return { title: m ? m[1] : full, artist: (m ? m[2] : (o?.author_name as string)) ?? '' };
    }
  }
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s*[([].*?[)\]]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function best(found: YtSong[], info: SongInfo): YtSong | undefined {
  const t = norm(info.title);
  const a = norm(info.artist.split(',')[0] ?? '');
  const scored = found.map((s) => {
    let score = 0;
    if (norm(s.title) === t) score += 4;
    else if (norm(s.title).includes(t) || t.includes(norm(s.title))) score += 2;
    if (a && norm(s.artist).includes(a)) score += 3;
    if (info.duration && s.duration) score -= Math.min(4, Math.abs(s.duration - info.duration) / 4);
    return { s, score };
  });
  scored.sort((x, y) => y.score - x.score);
  return scored[0] && scored[0].score > 1 ? scored[0].s : found[0];
}

/** Reproduce la canción de un enlace; devuelve false si no es un enlace de canción. */
export async function openSongLink(input: string): Promise<boolean> {
  const link = detectSong(input);
  if (!link) return false;
  try {
    if (link.kind === 'youtube') {
      const id = `yt:${link.videoId}`;
      if (!useLibrary.getState().remote[id]) {
        const d = await fetchSongDetails(link.videoId).catch(() => null);
        useLibrary.getState().addRemote([
          toTrack({
            videoId: link.videoId,
            title: d?.title || 'YouTube',
            artist: d?.artist,
            album: d?.album,
            thumbnail: d?.thumbnail,
            duration: d?.duration,
          }),
        ]);
      }
      Player.playTracks([id]);
      return true;
    }
    toast('Buscando la canción…');
    const info = await songInfo(link);
    // ¿Ya la tienes en el teléfono? Suena tu archivo.
    const local = matchLocalTrack(useLibrary.getState().tracks, { title: info.title, artist: info.artist });
    if (local) {
      Player.playTracks([local.id]);
      return true;
    }
    const found = await searchSongs(`${info.artist} ${info.title}`);
    const pick = best(found, info);
    if (!pick) {
      toast(`No encontramos “${info.title}”`);
      return true;
    }
    const track = toTrack(pick);
    useLibrary.getState().addRemote([track]);
    Player.playTracks([track.id]);
  } catch (e) {
    toast(e instanceof Error ? e.message : 'No se pudo abrir el enlace');
  }
  return true;
}

/** Texto compartido o enlace: canción, lista o álbum. */
export async function openShared(text: string) {
  if (await openSongLink(text)) return;
  let list = detectLink(text);
  if (list?.platform === 'short') list = await resolveShort(list.url).catch(() => null);
  if (list && list.platform !== 'short') {
    useUI.getState().openImport(true);
    void importPlaylist({ link: text });
    return;
  }
  // Enlace corto de Spotify/Deezer que resultó ser una canción.
  const short = /https?:\/\/(spotify\.link|link\.deezer\.com|deezer\.page\.link|on\.soundcloud\.com)\/\S+/.exec(
    text,
  )?.[0];
  if (short) {
    try {
      const res = await fetch(short, { headers: UA });
      if (await openSongLink(res.url)) return;
    } catch {
      // sin red
    }
  }
  toast('Ese enlace no es de una canción ni de una lista que Quartz pueda abrir');
}

let started = false;
/** Escucha "Compartir → Quartz" desde otras apps (Android). */
export function startShareIntake() {
  if (started || !QuartzCast) return;
  started = true;
  const first = QuartzCast.takeSharedText();
  if (first) void openShared(first);
  QuartzCast.addListener('onSharedText', (e) => void openShared(e.text));
}
