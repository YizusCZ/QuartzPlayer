/**
 * Deleting a song you have on the phone, whatever its origin. One saved from
 * YouTube only loses its file: it stays in the queue (and keeps playing) as
 * its stream. Any other leaves the queue too. Files from the phone's music
 * go through Android, which asks you to allow it.
 */
import { File } from 'expo-file-system';
import { Asset } from 'expo-media-library';
import { Player } from '@/audio/engine';
import { confirmDeleteDownloads, deleteDownloadedTrack, useYtDownloads } from '@/catalog/ytDownloads';
import { dropSavedCanvas } from '@/media/canvasDownloads';
import { useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import type { Track } from './types';

export const canDeleteTrack = (t: Track | undefined): t is Track =>
  !!t && t.source !== 'youtube' && t.source !== 'stream';

/** The YouTube video a local song was saved from, if it was. */
export function savedFromYouTube(track: Track): string | undefined {
  for (const [videoId, trackId] of Object.entries(useYtDownloads.getState().downloaded)) {
    if (trackId === track.id) return videoId;
  }
  // "Artist - Title (id).opus", or […] in older files.
  return /[[(]([\w-]{11})[\])]/.exec(track.filename)?.[1];
}

export async function deleteLocalTrack(track: Track): Promise<boolean> {
  if (track.source === 'youtube') return false;
  const videoId = savedFromYouTube(track);
  if (videoId && track.source !== 'device') return deleteDownloadedTrack(videoId);

  if (track.source === 'device') {
    // Android shows its own "allow Quartz to delete" prompt; declining throws.
    await new Asset(track.id.replace(/^ml:/, '')).delete();
  } else {
    try {
      new File(track.uri).delete();
    } catch {
      // already gone
    }
  }
  if (videoId) {
    // Saved from YouTube but read from the phone's music: the file is gone, the song stays online.
    deleteDownloadedTrack(videoId);
    useLibrary.getState().removeTrack(track.id);
    return true;
  }
  // Only once it is really gone (a declined prompt keeps it): out of the queue.
  Player.replaceTrack(track.id, null);
  useLibrary.getState().removeTrack(track.id);
  dropSavedCanvas(track.id);
  return true;
}

/** Asks in the app's own dialog, then deletes. */
export function confirmDeleteTrack(track: Track, after?: () => void) {
  const videoId = savedFromYouTube(track);
  if (videoId && track.source !== 'device') {
    confirmDeleteDownloads([videoId], { title: track.title, artwork: track.artwork });
    return;
  }
  useUI.getState().askConfirm({
    icon: 'trash-can-outline',
    artwork: track.artwork,
    destructive: true,
    confirmLabel: 'Eliminar',
    title: 'Eliminar del teléfono',
    message: videoId
      ? `Se borrará el archivo de “${track.title}” de este teléfono. Podrás seguir escuchándola en streaming.`
      : `Se borrará “${track.title}” de este teléfono. No se puede deshacer.`,
    onConfirm: () => {
      deleteLocalTrack(track)
        .then((ok) => {
          if (ok) useUI.getState().showToast(videoId ? 'Quitada de tu biblioteca' : 'Canción eliminada');
          after?.();
        })
        .catch(() => useUI.getState().showToast('No se eliminó la canción'));
    },
  });
}
