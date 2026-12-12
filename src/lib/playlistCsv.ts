/**
 * Exporta listas a CSV (una fila por canción) para abrirlas en una hoja de cálculo
 * o importarlas en otros servicios con herramientas como TuneMyMusic o Soundiiz.
 */
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { formatTime } from '@/library/types';
import { trackById, useLibrary, type Playlist } from '@/store/library';
import { useUI } from '@/store/ui';

const HEADER = ['Lista', 'Posición', 'Título', 'Artista', 'Álbum', 'Duración', 'Año', 'Formato', 'Origen', 'Enlace'];

const cell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function rows(p: Playlist): string[][] {
  const lib = useLibrary.getState();
  return p.trackIds.map((id, i) => {
    const t = trackById(lib, id);
    const yt = t?.source === 'youtube' ? `https://music.youtube.com/watch?v=${t.uri.slice(3)}` : '';
    return [
      p.name,
      String(i + 1),
      t?.title ?? '(canción eliminada)',
      t?.artist ?? '',
      t?.album ?? '',
      t?.duration ? formatTime(t.duration) : '',
      t?.year ? String(t.year) : '',
      t?.format.codec && t.format.codec !== 'UNKNOWN' ? t.format.codec : '',
      t?.source === 'youtube' ? 'YouTube Music' : t?.source === 'stream' ? 'Internet' : 'Teléfono',
      yt || t?.stream?.pageUrl || '',
    ];
  });
}

const safeName = (s: string) =>
  s
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .trim()
    .slice(0, 60) || 'lista';

/** Una lista, o todas si no se pasa ninguna. */
export async function exportPlaylistsCsv(playlists?: Playlist[]): Promise<void> {
  const list = playlists ?? useLibrary.getState().playlists;
  if (!list.length) {
    useUI.getState().showToast('No hay listas para exportar');
    return;
  }
  try {
    // BOM: Excel reconoce así los acentos.
    const body = [HEADER, ...list.flatMap(rows)].map((r) => r.map(cell).join(',')).join('\r\n');
    const name = list.length === 1 ? safeName(list[0].name) : 'Quartz-listas';
    const file = new File(Paths.cache, `${name}.csv`);
    if (file.exists) file.delete();
    file.create();
    file.write(`﻿${body}`);
    await Sharing.shareAsync(file.uri, {
      mimeType: 'text/csv',
      dialogTitle: 'Exportar lista',
      UTI: 'public.comma-separated-values-text',
    });
  } catch {
    useUI.getState().showToast('No se pudo exportar la lista');
  }
}
