import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import {
  cancelYtDownload,
  confirmDeleteDownloads,
  useYtDownloads,
  useYtInLibrary,
  videoIdOf,
} from '@/catalog/ytDownloads';
import { tap } from '@/lib/haptics';
import type { Track } from '@/library/types';
import { colors } from '@/theme';
import { Icon } from './Icon';
import { Txt } from './Txt';

/**
 * Para una canción de YouTube en tus listas: marca si ya está en el teléfono o se está
 * descargando. Tocarla cancela la descarga o pregunta si borrar la copia (y su Canvas).
 */
export function DownloadMark({ track }: { track: Track }) {
  const videoId = videoIdOf(track) ?? '';
  const saved = useYtInLibrary(videoId);
  const st = useYtDownloads((s) => s.items[videoId]);
  const busy = !saved && (st?.status === 'downloading' || st?.status === 'resolving' || st?.status === 'queued');
  if (!saved && !busy) return null;
  const pct = st?.status === 'downloading' && st.progress != null ? Math.round(st.progress * 100) : null;
  return (
    <Pressable
      onPress={() => {
        tap('select');
        if (busy) cancelYtDownload(videoId);
        else confirmDeleteDownloads([videoId], { title: track.title, artwork: track.artwork });
      }}
      hitSlop={8}
      style={styles.mark}
      accessibilityRole="button"
      accessibilityLabel={busy ? 'Cancelar descarga' : 'Descargada. Tocar para borrar la descarga'}
    >
      {busy ? (
        pct != null ? (
          <Txt variant="mono" style={{ fontSize: 11, color: colors.accent }}>
            {pct}%
          </Txt>
        ) : (
          <ActivityIndicator size={13} color={colors.accent} />
        )
      ) : (
        <Icon name="arrow-down-circle" size={16} color={colors.accent} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mark: { minWidth: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
});
