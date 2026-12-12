/**
 * "Descargar con Canvas": when a song is saved to the phone, its Canvas clip
 * (the 20 s window) is saved next to it in the documents folder, so it plays
 * offline and is never cleared with the cache.
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { Track } from '@/library/types';
import { useMedia } from '@/store/media';
import { useSettings } from '@/store/settings';
import { canvasHeight, canvasStart, cutClip } from './canvasClips';
import { pickCanvas } from './canvasPicker';

const savedDir = () => new Directory(Paths.document, 'canvas');
const fileFor = (trackId: string) => new File(savedDir(), `${trackId.replace(/[^\w-]/g, '_')}.mp4`);

/**
 * Save `track`'s Canvas for offline use, if the setting is on. `momentFrom`:
 * another id of the same song (the streamed one) whose hand-picked moment
 * should carry over to the download.
 */
export function saveCanvasWithDownload(track: Track, momentFrom?: string): Promise<boolean> {
  if (!useSettings.getState().canvasWithDownloads || !useSettings.getState().motionArt) return Promise.resolve(false);
  return enqueue(track, momentFrom);
}

/**
 * One at a time: a whole playlist finishing together used to fire dozens of searches and
 * cuts at once, and YouTube answered most of them with nothing. Each song gets a few tries.
 */
const jobs: { track: Track; momentFrom?: string; tries: number; done: (ok: boolean) => void }[] = [];
const queued = new Set<string>();
let busy = false;

function enqueue(track: Track, momentFrom?: string): Promise<boolean> {
  if (queued.has(track.id)) return Promise.resolve(false);
  queued.add(track.id);
  return new Promise((done) => {
    jobs.push({ track, momentFrom, tries: 0, done });
    void drain();
  });
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (jobs.length) {
      const job = jobs.shift()!;
      const ok = await saveOne(job.track, job.momentFrom);
      if (ok === 'retry' && job.tries < 2) {
        job.tries += 1;
        jobs.push(job);
        await new Promise((r) => setTimeout(r, 4000 * job.tries));
        continue;
      }
      queued.delete(job.track.id);
      job.done(ok === true);
    }
  } finally {
    busy = false;
  }
}

/** Saved songs (downloaded or imported) that still have no Canvas on disk: fetch theirs. */
export function saveMissingCanvases(tracks: Track[]) {
  if (!useSettings.getState().canvasWithDownloads || !useSettings.getState().motionArt) return 0;
  const files = useMedia.getState().canvasFiles ?? {};
  const missing = tracks.filter((t) => !files[t.id]);
  for (const t of missing) void enqueue(t);
  return missing.length;
}

async function saveOne(track: Track, momentFrom?: string): Promise<boolean | 'retry'> {
  if (useMedia.getState().canvasFiles?.[track.id]) return true;
  try {
    const pick = await pickCanvas(track, { anime: true });
    // null: this song has no footage that qualifies; nothing to retry.
    if (!pick) return false;
    const moments = useMedia.getState().canvasMoments ?? {};
    const chosen = moments[track.id] ?? (momentFrom ? moments[momentFrom] : undefined);
    if (chosen != null && moments[track.id] == null) useMedia.getState().setCanvasMoment(track.id, chosen);
    const start = canvasStart(chosen ?? pick.start, pick.duration);
    const uri = await cutClip(pick.videoId, start, canvasHeight(), fileFor(track.id));
    if (!uri) return 'retry';
    useMedia.getState().setCanvasFile(track.id, { uri, videoId: pick.videoId, start });
    return true;
  } catch {
    return 'retry';
  }
}

/** Forget (and delete) a song's saved Canvas, e.g. when the song is deleted. */
export function dropSavedCanvas(trackId: string) {
  try {
    const f = fileFor(trackId);
    if (f.exists) f.delete();
  } catch {
    // already gone
  }
  useMedia.getState().setCanvasFile(trackId, null);
}
