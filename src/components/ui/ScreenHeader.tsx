import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts, miseOn } from '@/theme';
import { IconButton } from './IconButton';
import { Txt } from './Txt';

export function ScreenHeader({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: insets.top + 4 }]}>
      <IconButton
        icon="chevron-left"
        size={28}
        label="Atrás"
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      />
      <View style={styles.title}>
        <Txt variant="heading" numberOfLines={1} style={miseOn && styles.miseTitle}>
          {title}
        </Txt>
        {subtitle ? (
          <Txt variant="caption" numberOfLines={1}>
            {subtitle}
          </Txt>
        ) : null}
      </View>
      <View style={styles.right}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingBottom: 6,
    backgroundColor: colors.bg,
    // Mise: no ruled header, the title sits in the frame like a title card.
    borderBottomWidth: miseOn ? 0 : StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  miseTitle: { fontFamily: fonts.condensedBold, fontSize: 23, lineHeight: 27 },
  title: { flex: 1, paddingHorizontal: 4 },
  right: { flexDirection: 'row', alignItems: 'center' },
});
