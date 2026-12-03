/**
 * Canvas clips on disk. The first time a Canvas plays it streams; meanwhile
 * just its 20 s window is cut out of the video (YouTubeModule.extractClip,
 * range requests, no re-encoding) into the cache, so every later play, and
 * the next song in the queue, starts at once from a small local file.
 *
 * Clips saved with a download live in the documents folder instead and are
 * never pruned (see canvasDownloads.ts).
 */
import { Directory, File, Paths } from 'expo-file-system';
import { useSettings, type CanvasQuality } from '@/store/settings';
import { YouTubeModule } from '../../modules/youtube';

/** Seconds of video a Canvas loops. */
export const CANVAS_WINDOW_SEC = 20;

export const CANVAS_QUALITY: Record<CanvasQuality, { height: number; label: string; detail: string }> = {
  data: { height: 480, label: 'Ahorro', detail: '480p · carga más rápido y gasta menos datos' },
  balanced: { height: 720, label: 'Equilibrada', detail: '720p · buena imagen sin esperas' },
  high: { height: 1080, label: 'Alta', detail: '1080p · la más nítida, tarda más la primera vez' },
};

export function canvasHeight(): number {
  return CANVAS_QUALITY[useSettings.getState().canvasQuality ?? 'balanced']?.height ?? 720;
}

/** Cached clips kept; each is a few MB. */
const MAX_CACHED = 40;

const cacheDir = () => new Directory(Paths.cache, 'canvas');
const clipName = (videoId: string, start: number, height: number) =>
  `${videoId.replace(/[^\w-]/g, '')}_${Math.round(start)}_${height}.mp4`;

/** The local clip for this window, if it was cut before. */
export function cachedClip(videoId: string, start: number, height = canvasHeight()): string | null {
  try {
    const f = new File(cacheDir(), clipName(videoId, start, height));
    return f.exists ? f.uri : null;
  } catch {
    return null;
  }
}

const inflight = new Map<string, Promise<string | null>>();
let pruning = false;

/** Cut `videoId`'s window from `start` into `dest` (or the cache); shared while it runs. */
export function cutClip(videoId: string, start: number, height: number, dest?: File): Promise<string | null> {
  const file = dest ?? new File(cacheDir(), clipName(videoId, start, height));
  const hit = inflight.get(file.uri);
  if (hit) return hit;
  const p = YouTubeModule.extractClip(videoId, Math.max(0, start), CANVAS_WINDOW_SEC, height, file.uri)
    .then((r) => r.uri)
    .catch(() => null)
    .finally(() => {
      inflight.delete(file.uri);
      if (!dest && !pruning) {
        pruning = true;
        void YouTubeModule.pruneClips(cacheDir().uri, MAX_CACHED).finally(() => (pruning = false));
      }
    });
  inflight.set(file.uri, p);
  return p;
}

/** Make sure the window is on disk for next time (does nothing if it already is). */
export function warmClip(videoId: string, start: number, height = canvasHeight()) {
  if (cachedClip(videoId, start, height)) return;
  void cutClip(videoId, start, height);
}

/**
 * Where the Canvas starts in a video: the moment you chose or the picker's
 * peak, else (no "most replayed" data) about a third of the way in; always
 * leaving room for the whole window. Matches the streamed loop's bounds.
 */
export function canvasStart(peak: number | undefined, duration: number | undefined): number {
  if (!duration || !Number.isFinite(duration)) return peak != null && peak >= 0 ? peak : 0;
  if (duration <= CANVAS_WINDOW_SEC + 6) return 0;
  const maxStart = Math.max(4, duration - CANVAS_WINDOW_SEC - 4);
  const raw = peak != null && Number.isFinite(peak) && peak >= 4 ? peak : Math.max(18, duration * 0.3);
  return Math.min(raw, maxStart);
}
