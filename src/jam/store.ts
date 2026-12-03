import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { persistStorage } from '@/store/storage';
import type { ChatMessage, GameState, Member, Reaction, RoomState } from './types';

/**
 * Who you are in a room: an avatar. The colour is what travels between phones
 * (older versions know only colours), and each colour has its own picture.
 */
export type JamGem = { name: string; color: string; avatar: number };

export const JAM_GEMS: JamGem[] = [
  { name: 'Rockero', color: '#F08A24', avatar: require('../../assets/images/avatars/a1.jpg') },
  { name: 'Al micro', color: '#F107A3', avatar: require('../../assets/images/avatars/a2.jpg') },
  { name: 'Solista', color: '#7B2FF7', avatar: require('../../assets/images/avatars/a3.jpg') },
  { name: 'Relajado', color: '#4FB3E8', avatar: require('../../assets/images/avatars/a4.jpg') },
  { name: 'Tierno', color: '#2EC4B6', avatar: require('../../assets/images/avatars/a5.jpg') },
  { name: 'Afinado', color: '#FFBF69', avatar: require('../../assets/images/avatars/a6.jpg') },
  { name: 'Serio', color: '#FF5A5F', avatar: require('../../assets/images/avatars/a7.jpg') },
];

export const JAM_COLORS = JAM_GEMS.map((g) => g.color);

/** The avatar for a member's colour (older or unknown colours get a stable one). */
export function gemFor(color: string): JamGem {
  const hit = JAM_GEMS.find((g) => g.color.toLowerCase() === color.toLowerCase());
  if (hit) return hit;
  let h = 0;
  for (const ch of color) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return JAM_GEMS[Math.abs(h) % JAM_GEMS.length];
}

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Who you are in rooms: kept between sessions. */
export const useJamProfile = create<{
  id: string;
  name: string;
  color: string;
  set: (p: { name?: string; color?: string }) => void;
}>()(
  persist(
    (set) => ({
      id: randomId(),
      name: `Oyente ${Math.floor(1000 + Math.random() * 9000)}`,
      color: JAM_COLORS[Math.floor(Math.random() * JAM_COLORS.length)],
      set: (p) => set(p),
    }),
    { name: 'quartz.jam', storage: persistStorage() },
  ),
);

export type JamStatus = 'idle' | 'connecting' | 'joined' | 'error';

type Jam = {
  status: JamStatus;
  error: string | null;
  code: string | null;
  isHost: boolean;
  room: RoomState | null;
  members: Member[];
  chat: ChatMessage[];
  reactions: Reaction[];
  /** Last measured gap to the host (ms, signed), for the sync badge. */
  drift: number | null;
  /** Chat messages arrived while the chat tab was closed. */
  unread: number;
  /** Host's name, shown once on the welcome card right after joining. */
  welcome: string | null;
  /** The connection dropped and is being restored (the room stays). */
  reconnecting: boolean;
  /** The YouTube song you were playing before opening the room, to share it in one tap. */
  previous: string | null;
};

export const useJam = create<Jam>()(() => ({
  status: 'idle',
  error: null,
  code: null,
  isHost: false,
  room: null,
  members: [],
  chat: [],
  reactions: [],
  drift: null,
  unread: 0,
  welcome: null,
  reconnecting: false,
  previous: null,
}));

export const inRoom = () => useJam.getState().status === 'joined';

/** The game being played in the room, if any (src/jam/games.ts). */
export const useGame = create<{ game: GameState | null }>()(() => ({ game: null }));

/** Guess the song hides the song until its answer is shown: in the player, the notification and Discord. */
export const songHidden = (g: GameState | null) =>
  !!g && g.kind === 'guess' && (g.phase === 'loading' || g.phase === 'countdown' || g.phase === 'playing');
