/**
 * Cinematic grades for the Canvas. The colour work is a view `filter` (on
 * Android a GPU RenderEffect, so it also grades the video surface for free);
 * the rest are light overlays: vignette, moving film grain, a soft bloom and
 * scope letterbox bars.
 */
import { useEffect } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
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

/**
 * The colour grade, applied to the footage's container. Android draws these as
 * one colour matrix on a hardware layer; contrast below 1 adds light even to
 * transparent pixels, so the grades only ever raise contrast and the graded
 * layer is kept opaque (see CanvasView).
 */
export function lookFilter(look: CanvasLook): ViewStyle['filter'] | undefined {
  switch (look) {
    case 'cine':
      return [{ contrast: 1.14 }, { saturate: 1.12 }, { brightness: 0.96 }];
    case 'noir':
      return [{ grayscale: 1 }, { contrast: 1.32 }, { brightness: 0.92 }];
    case 'vintage':
      return [{ sepia: 0.4 }, { saturate: 0.88 }, { brightness: 0.98 }];
    case 'dream':
      return [{ brightness: 1.06 }, { saturate: 1.16 }];
    case 'scope':
      return [{ contrast: 1.08 }, { saturate: 1.05 }];
    default:
      return undefined;
  }
}

const GRAIN = require('../../../assets/images/grain.png');
/** Grain tile size in dp (the 256 px texture, drawn at roughly device pixels). */
const TILE = 128;

/** Film grain: one noise tile, jittered a few times a second like real grain. */
export function Grain({ opacity, running = true }: { opacity: number; running?: boolean }) {
  const t = useSharedValue(0);
  useEffect(() => {
    if (!running) return;
    t.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(t);
  }, [t, running]);
  const jitter = useAnimatedStyle(() => {
    // Hop to one of 8 offsets (≈9 fps): steady grain looks like a dirty lens.
    const step = Math.min(7, Math.floor(t.value * 8));
    return {
      transform: [{ translateX: -((step * 37) % 128) }, { translateY: -((step * 71) % 128) }],
    };
  });
  // Android drew resizeMode="repeat" as a single tile (a lighter square in the
  // corner), so the tiles are laid out by hand: one bitmap, drawn N times.
  const { width, height } = useWindowDimensions();
  const cols = Math.ceil(width / TILE) + 1;
  const rows = Math.ceil(height / TILE) + 1;
  return (
    <Animated.View pointerEvents="none" style={[styles.grain, { opacity }, jitter]}>
      {Array.from({ length: rows }, (_, r) => (
        <View key={r} style={styles.grainRow}>
          {Array.from({ length: cols }, (_, c) => (
            <Image key={c} source={GRAIN} style={styles.tile} fadeDuration={0} />
          ))}
        </View>
      ))}
    </Animated.View>
  );
}

function Vignette({ strength }: { strength: number }) {
  const edge = `rgba(0,0,0,${strength})`;
  // Eased, wide falloff at the sides: a lens vignette, never a visible band.
  const side = [edge, `rgba(0,0,0,${strength * 0.5})`, `rgba(0,0,0,${strength * 0.16})`, 'rgba(0,0,0,0)'] as const;
  return (
    <>
      <LinearGradient
        pointerEvents="none"
        colors={side}
        locations={[0, 0.14, 0.3, 0.46]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        pointerEvents="none"
        colors={side}
        locations={[0, 0.14, 0.3, 0.46]}
        start={{ x: 1, y: 0.5 }}
        end={{ x: 0, y: 0.5 }}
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

/**
 * Everything drawn over the graded footage for a look. It fades in with the
 * clip, and the scope bars close in like a projector's masking.
 */
export function CanvasLookOverlay({ look, height }: { look: CanvasLook; height: number }) {
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = 0;
    shown.value = withTiming(1, { duration: 900, easing: Easing.out(Easing.exp) });
    return () => cancelAnimation(shown);
  }, [look, shown]);
  // 2.39:1 bars on a phone screen held upright: a cinema frame in the middle.
  const bar = Math.round(height * 0.17);
  const fade = useAnimatedStyle(() => ({ opacity: shown.value }));
  const topBar = useAnimatedStyle(() => ({ transform: [{ translateY: (shown.value - 1) * bar }] }));
  const bottomBar = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - shown.value) * bar }] }));
  if (look === 'none') return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, fade]}>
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
        {look === 'scope' ? <Grain opacity={0.07} /> : null}
      </Animated.View>
      {look === 'scope' ? (
        <>
          <Animated.View style={[styles.bar, { top: 0, height: bar }, topBar]} />
          <Animated.View style={[styles.bar, { bottom: 0, height: bar }, bottomBar]} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grain: { position: 'absolute', top: 0, left: 0, right: -TILE, bottom: -TILE, overflow: 'hidden' },
  grainRow: { flexDirection: 'row' },
  tile: { width: TILE, height: TILE },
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
