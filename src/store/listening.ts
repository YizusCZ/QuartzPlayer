/**
 * Registro de escucha por mes para "Tu resumen": cuántas veces sonó cada canción y
 * cuánto tiempo se escuchó. Se alimenta de las reproducciones que ya cuenta la
 * biblioteca (recordPlay), así que no añade trabajo al reproductor.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { persistStorage } from './storage';
import { trackById, useLibrary } from './library';

export type MonthLog = {
  /** id de pista → reproducciones */
  plays: Record<string, number>;
  /** segundos escuchados (aproximado: duración de cada canción que empezó) */
  seconds: number;
  /** hora del día (0–23) → reproducciones */
  hours: Record<number, number>;
};

type Listening = {
  /** "2026-12" → registro de ese mes */
  months: Record<string, MonthLog>;
  log: (id: string, seconds: number) => void;
};

export const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export const useListening = create<Listening>()(
  persist(
    (set) => ({
      months: {},
      log: (id, seconds) =>
        set((s) => {
          const key = monthKey();
          const m = s.months[key] ?? { plays: {}, seconds: 0, hours: {} };
          const hour = new Date().getHours();
          return {
            months: {
              ...s.months,
              [key]: {
                plays: { ...m.plays, [id]: (m.plays[id] ?? 0) + 1 },
                seconds: m.seconds + Math.max(0, Math.min(seconds, 3 * 3600)),
                hours: { ...m.hours, [hour]: (m.hours[hour] ?? 0) + 1 },
              },
            },
          };
        }),
    }),
    { name: 'quartz.listening', storage: persistStorage() },
  ),
);

let started = false;
/** Cada vez que la biblioteca cuenta una reproducción, también queda en el mes actual. */
export function startListeningLog() {
  if (started) return;
  started = true;
  useLibrary.subscribe((s, prev) => {
    if (s.plays === prev.plays) return;
    for (const [id, p] of Object.entries(s.plays)) {
      if (p.count === (prev.plays[id]?.count ?? 0)) continue;
      const t = trackById(s, id);
      // Las emisoras de radio no cuentan como canciones.
      if (!t || t.stream?.kind === 'radio') continue;
      useListening.getState().log(id, t.duration || 180);
    }
  });
}
