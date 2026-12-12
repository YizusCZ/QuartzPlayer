import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { tap } from '@/lib/haptics';
import { colors, radius, useAccent } from '@/theme';
import { Icon, type IconName } from './ui/Icon';
import { Txt } from './ui/Txt';

type Tile = { icon: IconName; title: string; detail: string; href: Href };

const TILES: Tile[] = [
  { icon: 'chart-box-outline', title: 'Tu resumen', detail: 'Lo que más escuchas', href: '/resumen' },
  { icon: 'radio', title: 'Radio', detail: 'Emisoras en vivo', href: '/radio' },
  { icon: 'podcast', title: 'Podcasts', detail: 'Programas y episodios', href: '/podcasts' },
  { icon: 'download-circle-outline', title: 'Música libre', detail: 'Para descargar gratis', href: '/discover' },
];

const SIZE = 112;

/**
 * Accesos de Inicio a Tu resumen, Radio, Podcasts y Música libre: tarjetas del mismo
 * tamaño y en la misma fila deslizable que «Escuchado recientemente».
 */
export function ExploreTiles() {
  useAccent();
  return (
    <FlatList
      horizontal
      data={TILES}
      keyExtractor={(t) => t.title}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      renderItem={({ item: t }) => (
        <Pressable
          onPress={() => (tap('select'), router.push(t.href))}
          style={({ pressed }) => [{ width: SIZE }, pressed && { opacity: 0.8 }]}
          accessibilityRole="button"
          accessibilityLabel={`${t.title}: ${t.detail}`}
        >
          <View style={styles.art}>
            <View style={[styles.glow, { backgroundColor: colors.accentSoft }]} />
            <Icon name={t.icon} size={44} color={colors.accent} />
          </View>
          <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 6, fontSize: 14 }}>
            {t.title}
          </Txt>
          <Txt variant="caption" numberOfLines={1} style={{ fontSize: 12 }}>
            {t.detail}
          </Txt>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: { gap: 12, paddingHorizontal: 16, paddingBottom: 8 },
  art: {
    width: SIZE,
    height: SIZE,
    borderRadius: radius.sm + 2,
    backgroundColor: colors.surface2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  glow: { position: 'absolute', width: SIZE * 0.72, height: SIZE * 0.72, borderRadius: SIZE },
});
