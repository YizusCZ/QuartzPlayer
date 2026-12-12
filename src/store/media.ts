import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { persistStorage } from './storage';

/** Apple Music motion artwork: square cover loop and the tall, full-screen one. */
export type MotionArt = { square?: string; tall?: string; artwork?: string };

/** Apple Music editorial artist media: looping cinematic hero video and high-res portrait. */
export type ArtistMedia = {
  /** Tall/portrait or square looping editorial video for mobile hero headers. */
  video?: string;
  /** Wide 16:9 editorial video loop when available. */
  wideVideo?: string;
  /** High-resolution artist portrait URL. */
  artwork?: string;
};

type Media = {
  /** Your own video per track id, shown by the "Vídeo" visualizer. */
  trackVideos: Record<string, string>;
  /** Your own video for every track that has none of its own. */
  globalVideo: string | null;
  /** The Canvas moment you chose by hand, per track id (start second in the official video). */
  canvasMoments: Record<string, number>;
  setCanvasMoment: (id: string, start: number | null) => void;
  /** Canvas clips saved with a downloaded song (offline), by track id. */
  canvasFiles: Record<string, { uri: string; videoId: string; start: number }>;
  setCanvasFile: (id: string, file: { uri: string; videoId: string; start: number } | null) => void;
  /** Motion artwork lookups by album key; null means "looked, nothing found". */
  motion: Record<string, { art: MotionArt | null; at: number }>;
  /** Cinematic artist video & portrait lookups by normalized artist key. */
  artists: Record<string, { media: ArtistMedia | null; at: number }>;
  setTrackVideo: (id: string, uri: string | null) => void;
  setGlobalVideo: (uri: string | null) => void;
  setMotion: (key: string, art: MotionArt | null) => void;
  setArtist: (key: string, media: ArtistMedia | null) => void;
  clearMotion: () => void;
};

export const useMedia = create<Media>()(
  persist(
    (set) => ({
      trackVideos: {},
      globalVideo: null,
      canvasMoments: {},
      setCanvasMoment: (id, start) =>
        set((s) => {
          const canvasMoments = { ...(s.canvasMoments ?? {}) };
          if (start == null) delete canvasMoments[id];
          else canvasMoments[id] = Math.round(start * 10) / 10;
          return { canvasMoments };
        }),
      canvasFiles: {},
      setCanvasFile: (id, file) =>
        set((s) => {
          const canvasFiles = { ...(s.canvasFiles ?? {}) };
          if (file) canvasFiles[id] = file;
          else delete canvasFiles[id];
          return { canvasFiles };
        }),
      motion: {},
      artists: {},
      setTrackVideo: (id, uri) =>
        set((s) => {
          const trackVideos = { ...s.trackVideos };
          if (uri) trackVideos[id] = uri;
          else delete trackVideos[id];
          return { trackVideos };
        }),
      setGlobalVideo: (globalVideo) => set({ globalVideo }),
      setMotion: (key, art) => set((s) => ({ motion: { ...s.motion, [key]: { art, at: Date.now() } } })),
      setArtist: (key, media) => set((s) => ({ artists: { ...(s.artists ?? {}), [key]: { media, at: Date.now() } } })),
      clearMotion: () => set({ motion: {}, artists: {} }),
    }),
    {
      name: 'quartz.media',
      storage: persistStorage(),
      version: 1,
      // v1: las fotos de artista ya no toman el primer resultado de iTunes; se buscan de nuevo.
      migrate: (persisted, version) => {
        const s = (persisted ?? {}) as Partial<Media>;
        return (version < 1 ? { ...s, artists: {} } : s) as Media;
      },
    },
  ),
);
