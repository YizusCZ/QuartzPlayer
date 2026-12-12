/**
 * Listas, mixes y páginas de YouTube Music a veces listan una canción por su videoclip
 * (con intro, escenas y otro audio). Aquí se cambia cada videoclip por la misma canción
 * en audio, cuando YouTube Music la tiene: se muestra y se reproduce la canción.
 *
 * Barato: una sola fila de búsquedas para toda la app (dos a la vez), los resultados se
 * guardan en el teléfono y las pantallas se repintan por tandas, no en cada hallazgo.
 */
import { useEffect, useMemo, useState } from 'react';
import { audioTwin, knownTwin, loadTwins, type YtSong } from './music';

const PARALLEL = 2;
const queue: YtSong[] = [];
const queued = new Set<string>();
let running = 0;
const listeners = new Set<() => void>();
let notify: ReturnType<typeof setTimeout> | null = null;

/** Repaint the screens waiting for twins, at most every 600 ms. */
function changed() {
  if (notify) return;
  notify = setTimeout(() => {
    notify = null;
    listeners.forEach((l) => l());
  }, 600);
}

function pump() {
  while (running < PARALLEL && queue.length) {
    const s = queue.pop()!; // newest first: the screen just opened
    running++;
    void audioTwin(s)
      .then((t) => t && changed())
      .finally(() => {
        running--;
        queued.delete(s.videoId);
        pump();
      });
  }
}

function want(songs: YtSong[]) {
  for (const s of songs) {
    if (!s.video || queued.has(s.videoId) || knownTwin(s.videoId) !== undefined) continue;
    queued.add(s.videoId);
    queue.push(s);
  }
  // A long list on screen: forget what the last screens asked for and nobody will see.
  if (queue.length > 120) queue.splice(0, queue.length - 120).forEach((s) => queued.delete(s.videoId));
  pump();
}

/** La versión en audio de un videoclip, con la portada del álbum y la duración real. */
function swap(s: YtSong, twin: YtSong): YtSong {
  return {
    ...s,
    videoId: twin.videoId,
    video: false,
    videoType: twin.videoType,
    duration: twin.duration ?? s.duration,
    album: s.album ?? twin.album,
    thumbnail: twin.thumbnail ?? s.thumbnail,
  };
}

export function withTwins(songs: YtSong[]): YtSong[] {
  return songs.map((s) => {
    const t = s.video ? knownTwin(s.videoId) : undefined;
    return t ? swap(s, t) : s;
  });
}

/** `songs` con cada videoclip cambiado por su canción en cuanto se encuentra. */
export function useAudioTwins(songs: YtSong[], enabled = true): YtSong[] {
  const [tick, setTick] = useState(0);
  const hasVideos = enabled && songs.some((s) => s.video);
  useEffect(() => {
    if (!hasVideos) return;
    let alive = true;
    const repaint = () => alive && setTick((n) => n + 1);
    listeners.add(repaint);
    void loadTwins().then(() => {
      if (!alive) return;
      repaint();
      want(songs);
    });
    return () => {
      alive = false;
      listeners.delete(repaint);
    };
  }, [songs, hasVideos]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `tick` marks new twins in the cache
  return useMemo(() => (hasVideos ? withTwins(songs) : songs), [songs, hasVideos, tick]);
}
