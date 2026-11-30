/**
 * Cinematic grades for the Canvas. The colour work is a view `filter` (on
 * Android a GPU RenderEffect, so it also grades the video surface for free);
 * the rest are light overlays: vignette, moving film grain, a soft bloom and
 * scope letterbox bars.
 */
import { useEffect } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { useSettings } from '@/store/settings';
import { colors, fonts } from '@/theme';
import type { CanvasLook } from '@/store/settings';

export const CANVAS_LOOKS: { id: CanvasLook; label: string; icon: IconName }[] = [
  { id: 'none', label: 'Natural', icon: 'circle-off-outline' },
  { id: 'cine', label: 'Cine', icon: 'movie-open-outline' },
  { id: 'noir', label: 'Noir', icon: 'contrast-circle' },
  { id: 'vintage', label: 'Vintage', icon: 'filmstrip-box' },
  { id: 'dream', label: 'Sueño', icon: 'weather-night' },
  { id: 'scope', label: 'Panorámico', icon: 'aspect-ratio' },
];

/** The colour grade, applied to the footage's container. */
export function lookFilter(look: CanvasLook): ViewStyle['filter'] | undefined {
  switch (look) {
    case 'cine':
      return [{ contrast: 1.14 }, { saturate: 1.12 }, { brightness: 0.96 }];
    case 'noir':
      return [{ grayscale: 1 }, { contrast: 1.32 }, { brightness: 0.92 }];
    case 'vintage':
      return [{ sepia: 0.42 }, { contrast: 0.94 }, { saturate: 0.86 }, { brightness: 1.03 }];
    case 'dream':
      return [{ brightness: 1.07 }, { saturate: 1.18 }, { contrast: 0.92 }];
    case 'scope':
      return [{ contrast: 1.08 }, { saturate: 1.05 }];
    default:
      return undefined;
  }
}

const GRAIN = require('../../../assets/images/grain.png');

/** Film grain: one noise tile, jittered a few times a second like real grain. */
function Grain({ opacity }: { opacity: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.linear }), -1, false);
  }, [t]);
  const jitter = useAnimatedStyle(() => {
    // Hop to one of 8 offsets (≈9 fps): steady grain looks like a dirty lens.
    const step = Math.floor(t.value * 8);
    return {
      transform: [{ translateX: -((step * 37) % 128) }, { translateY: -((step * 71) % 128) }],
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.grain, { opacity }, jitter]}>
      <Image source={GRAIN} resizeMode="repeat" style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

function Vignette({ strength }: { strength: number }) {
  const edge = `rgba(0,0,0,${strength})`;
  return (
    <>
      <LinearGradient
        pointerEvents="none"
        colors={[edge, 'rgba(0,0,0,0)']}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 0.32, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0)', edge]}
        start={{ x: 0.68, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        pointerEvents="none"
        colors={[edge, 'rgba(0,0,0,0)', 'rgba(0,0,0,0)', edge]}
        locations={[0, 0.22, 0.78, 1]}
        style={StyleSheet.absoluteFill}
      />
    </>
  );
}

/** Everything drawn over the graded footage for a look. */
export function CanvasLookOverlay({ look, height }: { look: CanvasLook; height: number }) {
  if (look === 'none') return null;
  // 2.39:1 bars on a phone screen held upright: a cinema frame in the middle.
  const bar = Math.round(height * 0.17);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {look === 'cine' ? <Vignette strength={0.42} /> : null}
      {look === 'noir' ? (
        <>
          <Vignette strength={0.62} />
          <Grain opacity={0.14} />
        </>
      ) : null}
      {look === 'vintage' ? (
        <>
          <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(255,170,90,0.07)' }]} />
          <Vignette strength={0.48} />
          <Grain opacity={0.18} />
        </>
      ) : null}
      {look === 'dream' ? (
        <>
          <LinearGradient
            colors={['rgba(255,236,220,0.16)', 'rgba(255,236,220,0)', 'rgba(190,170,255,0.12)']}
            locations={[0, 0.5, 1]}
            style={StyleSheet.absoluteFill}
          />
          <Vignette strength={0.28} />
        </>
      ) : null}
      {look === 'scope' ? (
        <>
          <View style={[styles.bar, { top: 0, height: bar }]} />
          <View style={[styles.bar, { bottom: 0, height: bar }]} />
          <Grain opacity={0.07} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grain: { position: 'absolute', top: 0, left: 0, right: -128, bottom: -128 },
  bar: { position: 'absolute', left: 0, right: 0, backgroundColor: '#000' },
});

/** The row of looks in the Canvas sheet. */
export function CanvasLookPicker() {
  const look = useSettings((s) => s.canvasLook ?? 'none');
  return (
    <View style={pick.wrap}>
      <Txt style={pick.title}>Efecto de cine</Txt>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={pick.row}>
        {CANVAS_LOOKS.map((l) => {
          const on = l.id === look;
          return (
            <Pressable
              key={l.id}
              onPress={() => {
                tap('select');
                useSettings.getState().set({ canvasLook: l.id });
              }}
              style={[pick.chip, on && { backgroundColor: colors.accent }]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
            >
              <Icon name={l.icon} size={18} color={on ? colors.onAccent : colors.text} />
              <Txt style={[pick.label, on && { color: colors.onAccent }]}>{l.label}</Txt>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const pick = StyleSheet.create({
  wrap: { paddingTop: 4, paddingBottom: 14, gap: 10 },
  title: { paddingHorizontal: 20, fontFamily: fonts.semibold, fontSize: 15.5, color: colors.text },
  row: { paddingHorizontal: 20, gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.09)',
  },
  label: { fontFamily: fonts.semibold, fontSize: 13.5, color: colors.text },
});
