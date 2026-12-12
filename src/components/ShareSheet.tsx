import { Pressable, Share, StyleSheet, View } from 'react-native';
import { savedFromYouTube } from '@/library/deleteTrack';
import type { Track } from '@/library/types';
import { tap } from '@/lib/haptics';
import { trackById, useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import { colors, radius } from '@/theme';
import { Artwork } from './ui/Artwork';
import { Icon } from './ui/Icon';
import { QrCode } from './ui/QrCode';
import { Sheet } from './ui/Sheet';
import { Txt } from './ui/Txt';

/** Un enlace que cualquiera puede abrir: YouTube Music para canciones, la página para radio y podcasts. */
export function shareLink(t: Track): string {
  if (t.source === 'youtube') return `https://music.youtube.com/watch?v=${t.uri.slice(3)}`;
  if (t.source === 'stream') return t.stream?.pageUrl || t.uri;
  const saved = savedFromYouTube(t);
  if (saved) return `https://music.youtube.com/watch?v=${saved}`;
  return `https://music.youtube.com/search?q=${encodeURIComponent(`${t.artist} ${t.title}`)}`;
}

/** "Compartir": enlace y código QR para que alguien a tu lado la abra con la cámara. */
export function ShareSheet() {
  const id = useUI((s) => s.shareFor);
  const track = useLibrary((s) => trackById(s, id ?? undefined));
  const close = () => useUI.getState().openShare(null);
  const link = track ? shareLink(track) : '';

  return (
    <Sheet visible={!!track} onClose={close}>
      {track ? (
        <View style={styles.body}>
          <View style={styles.head}>
            <Artwork uri={track.artwork} seed={track.album} size={52} radius={8} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong" numberOfLines={1}>
                {track.title}
              </Txt>
              <Txt variant="caption" numberOfLines={1}>
                {track.artist}
              </Txt>
            </View>
          </View>
          <View style={styles.qr} accessibilityLabel="Código QR de la canción">
            <QrCode value={link} size={220} />
          </View>
          <Txt variant="caption" style={{ textAlign: 'center' }}>
            Escanéalo con la cámara para abrir la canción
          </Txt>
          <Pressable
            onPress={() => {
              tap('select');
              void Share.share({ message: `${track.title} · ${track.artist}\n${link}` });
            }}
            style={[styles.btn, { backgroundColor: colors.accent }]}
            accessibilityRole="button"
          >
            <Icon name="share-variant" size={18} color={colors.onAccent} />
            <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
              Compartir enlace
            </Txt>
          </Pressable>
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  qr: {
    alignSelf: 'center',
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: '#FFFFFF',
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 24,
  },
});
