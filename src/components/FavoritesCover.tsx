import { StyleSheet, View } from 'react-native';
import { colors, useAccent } from '@/theme';
import { Icon } from './ui/Icon';

/** La portada de Favoritas, la lista fija de las canciones con corazón. */
export function FavoritesCover({ size, radius }: { size: number; radius: number }) {
  useAccent();
  return (
    <View style={[styles.box, { width: size, height: size, borderRadius: radius, backgroundColor: colors.accent }]}>
      <View style={[styles.ring, { width: size * 0.62, height: size * 0.62, borderRadius: size }]} />
      <Icon name="heart" size={Math.round(size * 0.36)} color={colors.onAccent} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  ring: { position: 'absolute', backgroundColor: 'rgba(255,255,255,0.16)' },
});
