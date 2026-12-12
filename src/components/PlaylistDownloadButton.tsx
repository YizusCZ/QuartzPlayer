import { useMemo } from 'react';
import { confirmDeleteDownloads, downloadYt, useYtDownloads, videoIdOf, ytInLibrary } from '@/catalog/ytDownloads';
import type { Track } from '@/library/types';
import { useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import type { HeroSecondaryAction } from './CinematicHero';

/**
 * El botón redondo de descarga de una lista de tu biblioteca: guarda sin conexión sus canciones de YouTube
 * y, cuando ya están todas en el teléfono, pasa a ser la papelera que borra esas descargas
 * (con sus Canvas). Cuenta tanto las canciones de YouTube como las ya guardadas como archivo.
 */
export function usePlaylistDownloadAction(tracks: Track[], name: string): HeroSecondaryAction | undefined {
  const items = useYtDownloads((s) => s.items);
  const downloaded = useYtDownloads((s) => s.downloaded);
  const library = useLibrary((s) => s.tracks);

  const songs = useMemo(
    () =>
      tracks.flatMap((t) => {
        const videoId = videoIdOf(t);
        return videoId ? [{ t, videoId }] : [];
      }),
    [tracks],
  );

  const status = useMemo(() => {
    let done = 0;
    let busy = 0;
    for (const { t, videoId } of songs) {
      const st = items[videoId]?.status;
      if (t.source !== 'youtube' || (downloaded[videoId] && library[downloaded[videoId]]) || ytInLibrary(videoId))
        done++;
      else if (st === 'downloading' || st === 'resolving' || st === 'queued') busy++;
    }
    return { done, busy };
  }, [songs, items, downloaded, library]);

  if (!songs.length) return undefined;
  const allDone = status.done === songs.length;
  const busy = status.busy > 0;

  const onPress = () => {
    if (busy) return;
    if (allDone) {
      const saved = songs.map((x) => x.videoId).filter((id) => !!ytInLibrary(id));
      if (saved.length) confirmDeleteDownloads(saved, { title: name, artwork: songs[0]?.t.artwork });
      else useUI.getState().showToast('Estas canciones son archivos tuyos, no descargas');
      return;
    }
    const pending = songs.filter(({ t, videoId }) => t.source === 'youtube' && !ytInLibrary(videoId));
    downloadYt(
      pending.map(({ t, videoId }) => ({
        videoId,
        title: t.title,
        artist: t.artist,
        album: t.album,
        thumbnail: t.artwork,
        duration: t.duration,
      })),
    );
    useUI.getState().showToast(`Guardando ${pending.length} canciones sin conexión…`);
  };

  return {
    icon: allDone ? 'delete-outline' : 'download',
    label: allDone
      ? 'Borrar las descargas de esta lista'
      : busy
        ? 'Descargando la lista'
        : 'Guardar la lista sin conexión',
    active: allDone,
    busy,
    onPress,
  };
}
