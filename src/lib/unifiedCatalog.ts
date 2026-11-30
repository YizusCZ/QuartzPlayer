/**
 * Seamless unification between your device's local library (FLAC, WAV, MP3,
 * saved YouTube tracks) and YouTube Music in the cloud:
 *  - Whenever a cloud song already exists locally, Quartz plays your local
 *    copy automatically (preserving Hi-Res / offline playback).
 *  - Artist & Album links everywhere open one unified page instead of asking
 *    the user to choose between "Biblioteca local" and "YouTube Music".
 */
import { router } from 'expo-router';
import { ytInLibrary } from '@/catalog/ytDownloads';
import { tap } from '@/lib/haptics';
import { isHiRes, type Track } from '@/library/types';
import { primaryArtistName } from '@/media/motion';
import { cleanArtistName, cleanSongTitle } from '@/youtube/music';

const normKey = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*[([].*?[)\]]\s*/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

let cachedMapRef: Record<string, Track> | null = null;
let byTitleArtist = new Map<string, Track>();
let byVideoId = new Map<string, Track>();

function ensureIndex(tracksMap: Record<string, Track>) {
  if (cachedMapRef === tracksMap) return;
  cachedMapRef = tracksMap;
  byTitleArtist = new Map();
  byVideoId = new Map();

  for (const t of Object.values(tracksMap)) {
    for (const m of t.filename.matchAll(/[[(]([\w-]{11})[\])]/g)) {
      byVideoId.set(m[1], t);
    }
    const title = normKey(cleanSongTitle(t.title));
    const artist = normKey(primaryArtistName(t.artist));
    if (!title) continue;
    const key = `${artist}\u0000${title}`;
    const prev = byTitleArtist.get(key);
    // Prefer Hi-Res or higher sample-rate local copy when duplicates exist.
    if (!prev || (isHiRes(t.format) && !isHiRes(prev.format))) {
      byTitleArtist.set(key, t);
    }
  }
}

/** Returns the user's local Track when a YouTube song is already on the device. */
export function matchLocalTrack(
  tracksMap: Record<string, Track>,
  song: { videoId?: string; title: string; artist?: string },
): Track | undefined {
  ensureIndex(tracksMap);
  if (song.videoId) {
    const savedId = ytInLibrary(song.videoId);
    if (savedId && tracksMap[savedId]) return tracksMap[savedId];
    const byVid = byVideoId.get(song.videoId);
    if (byVid) return byVid;
  }
  const title = normKey(cleanSongTitle(song.title));
  const artist = normKey(primaryArtistName(cleanArtistName(song.artist ?? '')));
  if (!title || !artist) return undefined;
  return byTitleArtist.get(`${artist}\u0000${title}`);
}

/** Local tracks belonging to an artist (case/accent-insensitive). */
export function localTracksForArtist(tracksMap: Record<string, Track>, artistName: string): Track[] {
  const want = normKey(primaryArtistName(artistName));
  if (!want) return [];
  return Object.values(tracksMap).filter((t) => {
    const a = normKey(primaryArtistName(t.albumArtist ?? t.artist));
    return a === want || (want.length >= 4 && (a.startsWith(want) || want.startsWith(a)));
  });
}

/** Local tracks belonging to an album. */
export function localTracksForAlbum(
  tracksMap: Record<string, Track>,
  albumTitle: string,
  artistName?: string,
): Track[] {
  const wantAlbum = normKey(albumTitle);
  const wantArtist = artistName ? normKey(primaryArtistName(artistName)) : '';
  if (!wantAlbum) return [];
  return Object.values(tracksMap).filter((t) => {
    const alb = normKey(t.album);
    if (alb !== wantAlbum && !(wantAlbum.length >= 5 && (alb.startsWith(wantAlbum) || wantAlbum.startsWith(alb)))) {
      return false;
    }
    if (!wantArtist) return true;
    const art = normKey(primaryArtistName(t.albumArtist ?? t.artist));
    return !art || art === wantArtist || art.includes(wantArtist) || wantArtist.includes(art);
  });
}

/** Opens the unified Artist page (resolving YouTube Music + merging local library tracks). */
export function openUnifiedArtist(artistName: string, browseId?: string) {
  const clean = primaryArtistName(cleanArtistName(artistName)) || artistName;
  tap('select');
  router.push({
    pathname: '/yt-browse',
    params: {
      browseId: browseId || `artist:${clean}`,
      title: clean,
      kind: 'artist',
    },
  });
}

/** Opens the unified Album page (resolving YouTube Music + merging local library tracks). */
export function openUnifiedAlbum(albumTitle: string, artistName?: string, browseId?: string) {
  const cleanArt = artistName ? primaryArtistName(cleanArtistName(artistName)) : '';
  tap('select');
  router.push({
    pathname: '/yt-browse',
    params: {
      browseId: browseId || `album:${cleanArt}\u0000${albumTitle}`,
      title: albumTitle,
      params: cleanArt,
      kind: 'album',
    },
  });
}
