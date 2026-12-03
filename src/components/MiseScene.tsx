/**
 * A Mise screen: its own projection behind the content. The cut between
 * screens is the stack's native dissolve (see _layout), drawn by the system
 * compositor, so nothing here animates and nothing can be left half-faded.
 */
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { MiseBackdrop } from '@/components/MiseBackdrop';
import { colors } from '@/theme';

export function MiseScene({ children, backdrop = true }: { children: ReactNode; backdrop?: boolean }) {
  return (
    <View style={styles.screen}>
      {backdrop ? <MiseBackdrop /> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.base },
});
