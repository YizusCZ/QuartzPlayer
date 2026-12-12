/**
 * Locutor con IA: cada pocas canciones, una voz presenta la que empieza (y despide la
 * anterior) como en la radio. El texto lo escribe un modelo gratuito y sin clave
 * (Pollinations) o, si el usuario lo elige, Gemini con su propia clave. Si el servicio no
 * responde se usa una frase hecha en el teléfono. La voz es la del teléfono (texto a voz de
 * Android). Solo se envían los títulos y artistas de esas dos canciones y la hora del día.
 */
import * as Speech from 'expo-speech';
import { trackById, useLibrary } from '@/store/library';
import { usePlayer } from '@/store/player';
import { useSettings } from '@/store/settings';
import type { Track } from '@/library/types';
import { duck, hostBlocked } from './engine';

const MODELS = ['gemini-flash-latest', 'gemini-2.5-flash'];

const STYLE: Record<'radio' | 'calm' | 'facts', string> = {
  radio: 'Eres un locutor de radio joven, con energía y buena onda.',
  calm: 'Eres un locutor de radio nocturno, de voz pausada y cálida.',
  facts: 'Eres un locutor de radio que comparte un dato breve y verdadero sobre la canción o el artista.',
};

function locale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'es-MX';
  } catch {
    return 'es-MX';
  }
}

function partOfDay(): string {
  const h = new Date().getHours();
  return h < 6 ? 'madrugada' : h < 12 ? 'mañana' : h < 19 ? 'tarde' : 'noche';
}

function prompt(prev: Track | undefined, next: Track): string {
  const style = STYLE[useSettings.getState().aiHostStyle] ?? STYLE.radio;
  return [
    style,
    `Es de ${partOfDay()}. Escribe lo que dirías al aire, en español, en una o dos frases y como máximo 35 palabras.`,
    prev ? `Acaba de sonar "${prev.title}" de ${prev.artist}.` : '',
    `Ahora empieza "${next.title}" de ${next.artist}${next.album && next.album !== next.title ? ` (del disco "${next.album}")` : ''}.`,
    'Presenta la canción que empieza. No inventes datos si no estás seguro. Sin emojis, sin comillas, sin hashtags,',
    'sin acotaciones entre paréntesis ni nombres de emisora. Solo el texto que se leerá en voz alta.',
  ]
    .filter(Boolean)
    .join(' ');
}

const clean = (out: string | undefined | null) =>
  out
    ? out
        .replace(/[*_#"“”«»]/g, '')
        .replace(/\s+/g, ' ')
        .trim() || null
    : null;

/** Pollinations: modelos de texto gratuitos, sin cuenta ni clave. */
async function writeFree(text: string, signal: AbortSignal): Promise<string | null> {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 15000);
  const stop = () => ctrl.abort();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const res = await fetch('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'openai', messages: [{ role: 'user', content: text }], private: true }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return clean(data.choices?.[0]?.message?.content);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}

const pickOne = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

/** Sin conexión o con el servicio caído: una frase armada en el teléfono. */
function writeLocal(prev: Track | undefined, next: Track): string {
  const greet = {
    madrugada: 'Seguimos en la madrugada',
    mañana: 'Buenos días',
    tarde: 'Buenas tardes',
    noche: 'Buenas noches',
  }[partOfDay()];
  const after = prev ? pickOne([`Venimos de ${prev.title}, de ${prev.artist}. `, `Eso fue ${prev.title}. `, '']) : '';
  return (
    after +
    pickOne([
      `${greet}, ahora suena ${next.title}, de ${next.artist}.`,
      `Sigue la música con ${next.artist} y ${next.title}.`,
      `Para ti, ${next.title}, de ${next.artist}.`,
      `Ahora, ${next.artist} con ${next.title}. Disfrútala.`,
    ])
  );
}

async function write(key: string, text: string, signal: AbortSignal): Promise<string | null> {
  for (const model of MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text }] }],
          generationConfig: { temperature: 0.9, maxOutputTokens: 200, thinkingConfig: { thinkingBudget: 0 } },
        }),
        signal,
      });
      if (res.status === 404) continue;
      if (!res.ok) return null;
      const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      return clean(data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join(''));
    } catch {
      if (signal.aborted) return null;
    }
  }
  return null;
}

/** Prueba la clave: null si funciona, o el motivo si no. */
export async function testGeminiKey(key: string): Promise<string | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=1`, {
      headers: { 'x-goog-api-key': key.trim() },
      signal: ctrl.signal,
    });
    if (res.ok) return null;
    return res.status === 400 || res.status === 403 ? 'La clave no es válida' : `Google respondió ${res.status}`;
  } catch {
    return 'Sin conexión';
  } finally {
    clearTimeout(t);
  }
}

let counter = 0;
let ctrl: AbortController | null = null;
let speaking = false;

function stop() {
  ctrl?.abort();
  ctrl = null;
  if (speaking) {
    void Speech.stop();
    speaking = false;
    duck(false);
  }
}

async function host(prevId: string | undefined, nextId: string) {
  const st = useSettings.getState();
  const lib = useLibrary.getState();
  const next = trackById(lib, nextId);
  if (!next || next.source === 'stream') return;
  const prev = trackById(lib, prevId);
  const c = new AbortController();
  ctrl = c;
  const ask = prompt(prev, next);
  const written =
    st.aiHostProvider === 'gemini' && st.geminiKey.trim()
      ? await write(st.geminiKey.trim(), ask, c.signal)
      : await writeFree(ask, c.signal);
  const text = c.signal.aborted ? null : (written ?? writeLocal(prev, next));
  // La canción cambió o se pausó mientras se escribía el texto: ya no tiene sentido decirlo.
  if (!text || c.signal.aborted) return;
  // Una canción de YouTube tarda un poco en arrancar: se espera a que suene (hasta 12 s).
  for (let i = 0; i < 24 && !usePlayer.getState().playing; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (c.signal.aborted) return;
  }
  const p = usePlayer.getState();
  if (c.signal.aborted || p.queue[p.index] !== nextId || !p.playing || hostBlocked()) return;
  speaking = true;
  duck(true);
  Speech.speak(text, {
    language: locale(),
    rate: st.aiHostStyle === 'calm' ? 0.92 : 1.02,
    onDone: () => {
      speaking = false;
      duck(false);
    },
    onStopped: () => {
      speaking = false;
      duck(false);
    },
    onError: () => {
      speaking = false;
      duck(false);
    },
  });
}

let started = false;
/** La última canción que vio el locutor (cambiar de canción toca `index` y `loadSeq` por separado). */
let lastId: string | undefined;
export function startAiHost() {
  if (started) return;
  started = true;
  lastId = usePlayer.getState().queue[usePlayer.getState().index];
  usePlayer.subscribe((s) => {
    const id = s.queue[s.index];
    // Pausar o saltar corta al locutor a media frase.
    if (speaking && (!s.playing || id !== lastId)) stop();
    if (!id || id === lastId) return;
    const prevId = lastId;
    lastId = id;
    const st = useSettings.getState();
    if (!st.aiHost || hostBlocked()) return;
    counter += 1;
    if (counter % st.aiHostEvery !== 0) return;
    stop();
    void host(prevId, id);
  });
}
