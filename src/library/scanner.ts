/**
 * Library discovery.
 *  - Android: every audio file indexed by MediaStore (READ_MEDIA_AUDIO).
 *  - Both platforms: files inside the app's Documents folder — imported from
 *    the Files picker, or copied over USB/Finder on iOS (UIFileSharingEnabled).
 * Tags and stream info are read by our own parser; covers are cached on disk.
 */
import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { createDownloadResumable } from 'expo-file-system/legacy';
import {
  addListener,
  Asset,
  AssetField,
  getPermissionsAsync,
  MediaType,
  Query,
  requestPermissionsAsync,
} from 'expo-media-library';
import { useLibrary } from '@/store/library';
import { useScan, type ScanState } from '@/store/scan';
import { useSettings } from '@/store/settings';
import { QuartzCore, type NativeMeta } from '../../modules/quartz-core';
import { hash, type ByteSource } from './bytes';
import { parseMetadata, type ParsedMeta, type Picture } from './metadata';
import type { AudioFormat, Track } from './types';

export const AUDIO_EXT = [
  'flac',
  'wav',
  'wave',
  'aif',
  'aiff',
  'aifc',
  'm4a',
  'mp4',
  'aac',
  'alac',
  'mp3',
  'ogg',
  'opus',
];
const IGNORED_DIRS = /\/(notifications|ringtones|alarms|voice notes|recordings|call ?rec\w*|whatsapp audio)\//i;
const SHORT_CLIP = 30;
/** Files whose tags are read per round; progress and the UI get a turn in between. */
const SCAN_BATCH = 24;

const ext = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';
export const isAudioFile = (name: string) => AUDIO_EXT.includes(ext(name));
const yieldToUI = () => new Promise<void>((r) => setTimeout(r, 0));

/* ───────── files ───────── */

function fileSource(uri: string): ByteSource & { close(): void } {
  const file = new File(uri);
  const handle = file.open(FileMode.ReadOnly);
  const size = handle.size ?? file.size;
  return {
    size,
    read(offset, length) {
      const len = Math.max(0, Math.min(length, size - offset));
      if (!len) return new Uint8Array(0);
      handle.offset = offset;
      return handle.readBytes(len);
    },
    close: () => handle.close(),
  };
}

/**
 * Persistent artwork folder inside Documents/artwork (excluded from audio scanning via APP_DIRS)
 * so Android OS cache purges never wipe extracted local library covers.
 */
export function artworkDir(): Directory {
  const dir = new Directory(Paths.document, 'artwork');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

const FOLDER_COVER_NAMES = [
  'cover.jpg',
  'cover.jpeg',
  'cover.png',
  'folder.jpg',
  'folder.jpeg',
  'folder.png',
  'album.jpg',
  'front.jpg',
];
const folderCoverMemo = new Map<string, string | null>();

function findFolderCover(folderPath: string): string | undefined {
  if (!folderPath || !folderPath.startsWith('/')) return undefined;
  if (folderCoverMemo.has(folderPath)) return folderCoverMemo.get(folderPath) ?? undefined;
  try {
    const folderUri = `file://${folderPath.replace(/\/$/, '')}`;
    for (const name of FOLDER_COVER_NAMES) {
      const candidate = new File(`${folderUri}/${name}`);
      if (candidate.exists && (candidate.size ?? 0) > 0) {
        folderCoverMemo.set(folderPath, candidate.uri);
        return candidate.uri;
      }
    }
  } catch {
    // unreadable directory
  }
  folderCoverMemo.set(folderPath, null);
  return undefined;
}

function isBrokenLocalArtwork(uri: string | undefined): boolean {
  if (!uri) return true;
  if (!uri.startsWith('file://')) return false;
  try {
    const f = new File(uri);
    return !f.exists || (f.size ?? 1) === 0;
  } catch {
    return true;
  }
}

function cacheArtwork(key: string, pic: Picture): string | undefined {
  try {
    const file = new File(artworkDir(), `${hash(key)}.${pic.mime.includes('png') ? 'png' : 'jpg'}`);
    if (!file.exists || (file.size ?? 0) === 0) {
      file.create({ overwrite: true });
      file.write(pic.data);
    }
    return file.uri;
  } catch {
    return undefined;
  }
}

function prettyName(filename: string): { title: string; artist?: string } {
  const base = filename
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .trim();
  const clean = base
    .replace(/^\d{1,3}[\s.\-_]+/, '')
    .replace(/\s*[[(][\w-]{11}[\])]$/, '')
    .trim();
  const m = /^(.+?)\s+-\s+(.+)$/.exec(clean);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: clean };
}

type Candidate = {
  id: string;
  filename: string;
  source: Track['source'];
  modified: number;
  duration?: number;
  uri?: string;
  assetId?: string;
};

function decodePath(uri: string): string {
  const path = uri.replace(/^file:\/\//, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

type Located = Candidate & { uri: string };

/** Reads a file's tags on the JS thread. Batches of files go through `readTracks`. */
export function readTrack(c: Located): Track {
  const src = fileSource(c.uri);
  let meta;
  try {
    meta = parseMetadata(src, c.filename);
  } finally {
    src.close();
  }
  const picture = meta.picture;
  return buildTrack(c, meta, src.size, (artist, album) =>
    picture ? cacheArtwork(`${meta.albumArtist ?? artist}|${album}|${picture.data.length}`, picture) : undefined,
  );
}

/** Several files at once, in Rust off the JS thread; any it cannot open is read the JS way. */
async function readTracks(list: Located[]): Promise<(Track | null)[]> {
  let found: (NativeMeta | null)[] = list.map(() => null);
  const dir = artworkDir().uri.replace(/\/$/, '');
  if (QuartzCore.available && list.every((c) => c.uri.startsWith('file://'))) {
    try {
      found = await QuartzCore.readTags(
        list.map((c) => ({ path: decodePath(c.uri), name: c.filename })),
        decodePath(dir),
      );
    } catch {
      // the JS reader below handles them all
    }
  }
  return list.map((c, i) => {
    const m = found[i];
    try {
      if (!m) return readTrack(c);
      const meta = { ...m, format: m.format as AudioFormat };
      return buildTrack(c, meta, m.size, () => (m.picture ? `${dir}/${m.picture}` : undefined));
    } catch {
      return null;
    }
  });
}

function buildTrack(
  c: Located,
  meta: Omit<ParsedMeta, 'picture'>,
  size: number,
  embeddedArt: (artist: string, album: string) => string | undefined,
): Track {
  const folder = decodePath(c.uri).replace(/\/[^/]*$/, '') || 'Música';
  const isYt = folder === 'YouTube' || folder.endsWith('/YouTube');
  const guess = prettyName(c.filename);
  const artist = meta.artist || guess.artist || 'Artista desconocido';
  const rawAlbum = meta.album;
  const album =
    rawAlbum && rawAlbum !== 'YouTube'
      ? rawAlbum
      : isYt
        ? artist !== 'Artista desconocido'
          ? `${artist} - Single`
          : 'Sencillo'
        : folder.split('/').pop() || 'Álbum desconocido';

  let artwork = embeddedArt(artist, album) ?? findFolderCover(folder);

  if (!artwork && isYt) {
    const vidMatch = /[[(]([\w-]{11})[\])]/.exec(c.filename);
    if (vidMatch?.[1]) {
      const vid = vidMatch[1];
      const cached = new File(artworkDir(), `${hash(vid)}.jpg`);
      if (cached.exists && (cached.size ?? 0) > 0) {
        artwork = cached.uri;
      } else {
        const legacyCached = new File(new Directory(Paths.cache, 'artwork'), `${hash(vid)}.jpg`);
        if (legacyCached.exists && (legacyCached.size ?? 0) > 0) {
          try {
            legacyCached.copySync(cached);
            artwork = cached.uri;
          } catch {
            artwork = legacyCached.uri;
          }
        } else {
          artwork = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
        }
      }
    }
  }
  return {
    id: c.id,
    uri: c.uri,
    filename: c.filename,
    folder,
    title: meta.title || guess.title,
    artist,
    album,
    albumArtist: meta.albumArtist,
    genre: meta.genre,
    year: meta.year,
    trackNo: meta.trackNo,
    discNo: meta.discNo,
    duration: meta.duration || c.duration || 0,
    size,
    format: meta.format,
    artwork,
    addedAt: c.modified || Date.now(),
    mtime: c.modified,
    source: c.source,
  };
}

/* ───────── discovery ───────── */

export function musicDir(): Directory {
  const dir = new Directory(Paths.document, 'Music');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

/**
 * Quartz's own folders in Documents: video backgrounds (an .mp4 would pass as
 * audio), covers and stickers. They are never music.
 */
// Quartz's own folders: never music (canvas = Canvas clips saved with downloads; models = the stem model).
const APP_DIRS = new Set(['videos', 'covers', 'stickers', 'artwork', 'canvas', 'models']);

function walk(dir: Directory, out: Candidate[], depth = 0) {
  if (depth > 6) return;
  for (const entry of dir.list()) {
    if (entry instanceof Directory) {
      if (depth === 0 && APP_DIRS.has(entry.name.toLowerCase())) continue;
      if (!entry.name.startsWith('.')) walk(entry, out, depth + 1);
    } else if (isAudioFile(entry.name)) {
      out.push({
        id: `f:${hash(entry.uri)}`,
        uri: entry.uri,
        filename: entry.name,
        source: 'imported',
        modified: entry.modificationTime ?? 0,
      });
    }
  }
}

async function deviceCandidates(prompt: boolean): Promise<Candidate[]> {
  if (Platform.OS !== 'android') return [];
  const perm = prompt ? await requestPermissionsAsync(false, ['audio']) : await getPermissionsAsync(false, ['audio']);
  if (!perm.granted) {
    if (prompt) throw new Error('Quartz necesita permiso para leer tu música.');
    return [];
  }
  const metas = await new Query().eq(AssetField.MEDIA_TYPE, MediaType.AUDIO).exeForMetadata();
  return metas
    .filter((m) => m.filename && isAudioFile(m.filename))
    .map((m) => ({
      id: `ml:${m.id}`,
      assetId: m.id,
      filename: m.filename!,
      source: 'device' as const,
      modified: m.modificationTime ?? 0,
      // MediaStore reports milliseconds on some OEM builds.
      duration: m.duration ? (m.duration > 36000 ? m.duration / 1000 : m.duration) : undefined,
    }));
}

let running: Promise<void> | null = null;
let queued = false;

/**
 * Incremental scan. Only files that are new or changed since the last scan are
 * opened; everything else is a cheap id/mtime comparison. When nothing changed
 * the library store is not touched at all (no re-render, no disk write).
 *
 * `manual` shows progress from the start and may show the permission prompt;
 * background scans stay invisible unless there are new files to read.
 */
export function scanLibrary(opts: { manual?: boolean } = {}): Promise<void> {
  if (running) {
    queued = true;
    return running;
  }
  running = doScan(!!opts.manual).finally(() => {
    running = null;
    if (queued) {
      queued = false;
      void scanLibrary();
    }
  });
  return running;
}

async function doScan(manual: boolean) {
  const setScan = (patch: Partial<ScanState>) => useScan.setState(patch);
  if (manual) setScan({ running: true, done: 0, total: 0, message: 'Buscando música…' });
  try {
    const candidates: Candidate[] = [];
    walk(Paths.document, candidates);
    try {
      candidates.push(...(await deviceCandidates(manual || useLibrary.getState().lastScan == null)));
    } catch (e) {
      setScan({ message: (e as Error).message });
    }

    folderCoverMemo.clear();
    const { tracks: known, skipped: knownSkipped } = useLibrary.getState();
    const skipShort = useSettings.getState().skipShortClips;
    const tracks: Record<string, Track> = {};
    const skipped: Record<string, number> = {};
    const fresh: Candidate[] = [];
    for (const c of candidates) {
      const prev = known[c.id];
      const coverAlive = prev ? !isBrokenLocalArtwork(prev.artwork) : false;
      if (prev && prev.mtime === c.modified && (coverAlive || (!manual && !prev.artwork))) {
        tracks[c.id] = prev;
      } else if (knownSkipped[c.id] === c.modified && !manual) {
        skipped[c.id] = c.modified;
      } else {
        fresh.push(c);
      }
    }
    const removed = Object.keys(known).some((id) => !tracks[id]) && fresh.length === 0;

    if (fresh.length) setScan({ running: true, done: 0, total: fresh.length, message: 'Leyendo etiquetas…' });
    for (let i = 0; i < fresh.length; i += SCAN_BATCH) {
      const batch: Located[] = [];
      for (const c of fresh.slice(i, i + SCAN_BATCH)) {
        try {
          const uri = c.uri ?? (await new Asset(c.assetId!).getUri());
          if (IGNORED_DIRS.test(decodePath(uri))) skipped[c.id] = c.modified;
          else batch.push({ ...c, uri });
        } catch {
          skipped[c.id] = c.modified;
        }
      }
      const read = await readTracks(batch);
      batch.forEach((c, k) => {
        const found = read[k];
        // Unreadable (DRM, cloud placeholder, permissions): remember it so we do not retry every launch.
        if (!found) {
          skipped[c.id] = c.modified;
          return;
        }
        // A cover you chose survives the file being read again.
        const prevCustom = known[c.id]?.customArtwork;
        const track = prevCustom
          ? { ...found, customArtwork: prevCustom, originalArtwork: found.artwork, artwork: prevCustom }
          : found;
        if (skipShort && track.source === 'device' && track.duration > 0 && track.duration < SHORT_CLIP) {
          skipped[c.id] = c.modified;
          return;
        }
        tracks[c.id] = track;
      });
      setScan({ done: Math.min(i + SCAN_BATCH, fresh.length) });
      await yieldToUI();
    }

    const changed =
      fresh.length > 0 ||
      removed ||
      Object.keys(known).length !== Object.keys(tracks).length ||
      !useLibrary.getState().lastScan;
    // A download may have finished while we were scanning: keep songs from
    // Música libre (their metadata and licence come from the service, not the file).
    const latest = useLibrary.getState().tracks;
    for (const t of Object.values(latest)) {
      const isYt = t.folder === 'YouTube' || t.folder.endsWith('/YouTube');
      if (!t.origin && !isYt) continue;
      if (tracks[t.id] || new File(t.uri).exists) {
        const cur = tracks[t.id];
        tracks[t.id] = isBrokenLocalArtwork(t.artwork) && cur?.artwork ? { ...t, artwork: cur.artwork } : t;
      }
    }
    if (changed) useLibrary.getState().setLibrary(tracks, skipped);
    void healMissingCovers();
    setScan({ running: false, done: fresh.length, total: fresh.length, message: undefined });
  } catch (e) {
    setScan({ running: false, message: (e as Error).message });
  }
}

let watching = false;
let debounce: ReturnType<typeof setTimeout> | undefined;

function isLowQualityYtCover(t: Track): boolean {
  if (t.customArtwork) return false;
  if (!t.artwork) return true;
  if (/i\.ytimg\.com/.test(t.artwork)) return true;
  // Old 480x360 letterboxed YouTube thumbnails were saved as `<hash>.jpg` (< 35 KB), whereas 1200x1200 square covers use `_hq.jpg` or `itunes_`.
  const isYtTrack = t.folder === 'YouTube' || t.folder.endsWith('/YouTube');
  if (isYtTrack && t.artwork.startsWith('file://') && !t.artwork.includes('_hq.') && !t.artwork.includes('itunes_')) {
    try {
      const f = new File(t.artwork);
      return !f.exists || (f.size ?? 0) < 42_000;
    } catch {
      return true;
    }
  }
  return false;
}

let healing = false;

/**
 * Self-heals local tracks whose cached cover file was wiped by OS cache cleanup,
 * lacked embedded tags, or had a low-res 4:3 letterboxed YouTube thumbnail:
 *  1. Re-reads embedded / folder cover into persistent Documents/artwork.
 *  2. Upgrades missing or low-res letterboxed covers to true 1:1 1200×1200 square album covers from iTunes.
 */
export async function healMissingCovers() {
  if (healing) return;
  healing = true;
  try {
    const all = Object.values(useLibrary.getState().tracks);
    const broken = all.filter((t) => !t.customArtwork && isBrokenLocalArtwork(t.artwork));

    const repaired: Track[] = [];
    for (let i = 0; i < broken.length; i++) {
      const t = broken[i];
      try {
        if (t.uri.startsWith('file://') && new File(t.uri).exists) {
          const reread = readTrack({
            id: t.id,
            uri: t.uri,
            filename: t.filename,
            source: t.source,
            modified: t.mtime,
            duration: t.duration,
          });
          if (reread.artwork && !isBrokenLocalArtwork(reread.artwork) && !/i\.ytimg\.com/.test(reread.artwork)) {
            repaired.push({ ...t, artwork: reread.artwork });
            continue;
          }
        }
      } catch {
        // continue to 1200x1200 square lookup below
      }
      if (i % 6 === 5) await yieldToUI();
    }
    if (repaired.length) useLibrary.getState().upsertTracks(repaired);

    // Upgrade missing OR low-res 4:3 letterboxed covers to crisp 1200x1200 1:1 square covers (one lookup per album).
    if (!useSettings.getState().motionArt) return;
    const needsHqSquare = Object.values(useLibrary.getState().tracks).filter(
      (t) => !t.customArtwork && (isBrokenLocalArtwork(t.artwork) || isLowQualityYtCover(t)),
    );
    const byAlbum = new Map<string, Track[]>();
    for (const t of needsHqSquare) {
      const artist = (t.albumArtist ?? t.artist ?? '').trim();
      if (!artist || /^(unknown|desconocido|artista desconocido)$/i.test(artist)) continue;
      const key = `${artist.toLowerCase()}\u0000${(t.album ?? '').toLowerCase()}`;
      const bucket = byAlbum.get(key);
      if (bucket) bucket.push(t);
      else byAlbum.set(key, [t]);
    }

    let lookups = 0;
    for (const [albumKey, group] of byAlbum) {
      if (lookups >= 32) break;
      lookups++;
      const sample = group[0];
      const hasAlb =
        !!sample.album &&
        !/^(unknown|desconocido|álbum desconocido|música|music|download|downloads|sencillo)$/i.test(sample.album) &&
        !/ - single$/i.test(sample.album);
      const q = `${sample.albumArtist ?? sample.artist} ${hasAlb ? sample.album : sample.title}`.trim();
      try {
        const res = await fetch(
          `https://itunes.apple.com/search?entity=${hasAlb ? 'album' : 'song'}&limit=3&term=${encodeURIComponent(q)}`,
        );
        if (!res.ok) continue;
        const json = (await res.json()) as { results?: { artworkUrl100?: string }[] };
        const artUrl = json.results?.[0]?.artworkUrl100?.replace(/\/\d+x\d+bb\./, '/1200x1200bb.');
        if (!artUrl) continue;
        const dest = new File(artworkDir(), `itunes_${hash(albumKey)}_1200.jpg`);
        const dl = await createDownloadResumable(artUrl, dest.uri, {}).downloadAsync().catch(() => null);
        const finalUri = dl?.uri ?? artUrl;
        useLibrary.getState().upsertTracks(group.map((tr) => ({ ...tr, artwork: finalUri })));
      } catch {
        // offline: retry next launch
      }
      await yieldToUI();
    }
  } finally {
    healing = false;
  }
}

/**
 * Called once at launch: scans on first run, otherwise heals missing covers immediately
 * and runs a quiet diff a few seconds after start-up.
 */
export function startLibraryWatch() {
  if (watching) return;
  watching = true;
  const runStartupCheck = () => {
    const first = useLibrary.getState().lastScan == null;
    if (first) void scanLibrary({ manual: true });
    else {
      void healMissingCovers();
      if (useSettings.getState().scanOnLaunch) setTimeout(() => void scanLibrary(), 2500);
    }
  };
  if (useLibrary.persist.hasHydrated()) runStartupCheck();
  else useLibrary.persist.onFinishHydration(runStartupCheck);
  if (Platform.OS === 'android') {
    try {
      addListener(() => {
        clearTimeout(debounce);
        debounce = setTimeout(() => void scanLibrary(), 5000);
      });
    } catch {
      // media library events unavailable
    }
  }
}

/** Opens the system file picker and copies the chosen files into Documents/Music. */
export async function importFiles(): Promise<number> {
  const res = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true });
  if (res.canceled) return 0;
  const dest = musicDir();
  const added: Track[] = [];
  for (const a of res.assets) {
    if (!isAudioFile(a.name)) continue;
    try {
      let target = new File(dest, a.name);
      for (let n = 2; target.exists; n++) target = new File(dest, a.name.replace(/(\.[^.]+)$/, ` (${n})$1`));
      new File(a.uri).moveSync(target);
      added.push(
        readTrack({
          id: `f:${hash(target.uri)}`,
          uri: target.uri,
          filename: target.name,
          source: 'imported',
          modified: target.modificationTime ?? Date.now(),
        }),
      );
    } catch {
      // ignore the single failing file
    }
  }
  useLibrary.getState().upsertTracks(added);
  return added.length;
}

/** Deletes an imported file from Documents (device files are left untouched). */
export function deleteImported(track: Track) {
  if (track.source !== 'imported') return;
  try {
    new File(track.uri).delete();
  } catch {
    // already gone
  }
  useLibrary.getState().removeTrack(track.id);
}
