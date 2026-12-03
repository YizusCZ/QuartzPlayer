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
export async function saveCanvasWithDownload(track: Track, momentFrom?: string): Promise<boolean> {
  if (!useSettings.getState().canvasWithDownloads || !useSettings.getState().motionArt) return false;
  try {
    const pick = await pickCanvas(track, { anime: true });
    if (!pick) return false;
    const moments = useMedia.getState().canvasMoments ?? {};
    const chosen = moments[track.id] ?? (momentFrom ? moments[momentFrom] : undefined);
    if (chosen != null && moments[track.id] == null) useMedia.getState().setCanvasMoment(track.id, chosen);
    const start = canvasStart(chosen ?? pick.start, pick.duration);
    const uri = await cutClip(pick.videoId, start, canvasHeight(), fileFor(track.id));
    if (!uri) return false;
    useMedia.getState().setCanvasFile(track.id, { uri, videoId: pick.videoId, start });
    return true;
  } catch {
    return false;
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
