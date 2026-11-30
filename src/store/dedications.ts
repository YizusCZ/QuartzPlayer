import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Player } from '@/audio/engine';
import type { Track } from '@/library/types';
import { trackById, useLibrary } from './library';
import { persistStorage } from './storage';

export type DedicationStyle = 'glass' | 'cassette' | 'vinyl';

export type DedicationTrackSnapshot = {
  id: string;
  uri: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  duration: number;
  source?: Track['source'];
};

export type Dedication = {
  id: string;
  createdAt: number;
  to: string;
  from?: string;
  message: string;
  lyricQuote?: string;
  timestampSec?: number;
  style: DedicationStyle;
  accent: string;
  track: DedicationTrackSnapshot;
};

type DedicationsStore = {
  items: Dedication[];
  add: (entry: Omit<Dedication, 'id' | 'createdAt'>) => Dedication;
  remove: (id: string) => void;
};

export const useDedications = create<DedicationsStore>()(
  persist(
    (set) => ({
      items: [],
      add: (entry) => {
        const created: Dedication = {
          ...entry,
          id: `ded_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          createdAt: Date.now(),
        };
        set((s) => ({ items: [created, ...s.items] }));
        return created;
      },
      remove: (id) => set((s) => ({ items: s.items.filter((d) => d.id !== id) })),
    }),
    { name: 'quartz.dedications', storage: persistStorage() },
  ),
);

export function snapshotTrackForDedication(t: Track): DedicationTrackSnapshot {
  return {
    id: t.id,
    uri: t.uri,
    title: t.title,
    artist: t.artist,
    album: t.album,
    artwork: t.artwork,
    duration: t.duration,
    source: t.source,
  };
}

/**
 * Plays the song attached to a dedication (registering remote YouTube tracks if
 * needed) and optionally jumps straight to the dedicated timestamp moment.
 */
export function playDedicatedTrack(d: Dedication): boolean {
  const lib = useLibrary.getState();
  let existing = trackById(lib, d.track.id);
  if (!existing && d.track.uri.startsWith('yt:')) {
    const hydrated: Track = {
      id: d.track.id,
      uri: d.track.uri,
      filename: d.track.title,
      folder: 'YouTube Music',
      title: d.track.title,
      artist: d.track.artist,
      album: d.track.album,
      duration: d.track.duration,
      artwork: d.track.artwork,
      format: { codec: 'OPUS', channels: 2, sampleRate: 48000 },
      addedAt: d.createdAt,
      mtime: 0,
      source: 'youtube',
    };
    lib.addRemote([hydrated]);
    existing = hydrated;
  }
  if (!existing) return false;
  Player.playTracks([existing.id], 0);
  if (d.timestampSec != null && d.timestampSec > 1) {
    const sec = d.timestampSec;
    setTimeout(() => Player.seek(sec), 420);
  }
  return true;
}
