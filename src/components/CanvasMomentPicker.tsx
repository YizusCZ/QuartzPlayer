/**
 * Choose which 20 s of the official video your Canvas loops. The strip is the
 * video's "most replayed" curve; drag (or tap) the window along it. The
 * Canvas behind the sheet jumps there when you let go.
 */
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Icon } from '@/components/ui/Icon';
import { Txt } from '@/components/ui/Txt';
import { useOfficialCanvasClip } from '@/components/visualizers/VideoStage';
import { tap } from '@/lib/haptics';
import { formatTime, type Track } from '@/library/types';
import { CANVAS_WINDOW_SEC, HEAT_BINS } from '@/media/canvasPicker';
import { useMedia } from '@/store/media';
import { colors, fonts, radius, withAlpha } from '@/theme';

const STRIP_H = 64;

export function CanvasMomentPicker({ track }: { track: Track }) {
  const { clip, loading } = useOfficialCanvasClip(track, true, true);
  const chosen = useMedia((s) => s.canvasMoments?.[track.id]);
  const [w, setW] = useState(0);
  const dur = clip?.duration ?? 0;
  const start = chosen ?? clip?.peakStart ?? 0;
  const winW = dur > 0 && w > 0 ? Math.max(28, (CANVAS_WINDOW_SEC / dur) * w) : 0;
  const maxLeft = Math.max(0, w - winW);

  const left = useSharedValue(0);
  const from = useSharedValue(0);
  const [shown, setShown] = useState(start);
  useEffect(() => {
    if (!w || !dur) return;
    left.value = withTiming(Math.min(maxLeft, (start / dur) * w), { duration: 240 });
  }, [w, dur, start, maxLeft, left]);

  // Re-render the time label only when the whole second changes.
  useAnimatedReaction(
    () => (w > 0 && dur > 0 ? Math.round((left.value / w) * dur) : 0),
    (sec, prev) => {
      if (sec !== prev) scheduleOnRN(setShown, sec);
    },
  );

  const commit = (px: number) => {
    if (!w || !dur) return;
    tap('select');
    useMedia.getState().setCanvasMoment(track.id, (px / w) * dur);
  };

  const pan = Gesture.Pan()
    .activeOffsetX([-6, 6])
    .onBegin(() => {
      'worklet';
      from.set(left.value);
    })
    .onUpdate((e) => {
      'worklet';
      left.set(Math.min(maxLeft, Math.max(0, from.value + e.translationX)));
    })
    .onEnd(() => {
      'worklet';
      scheduleOnRN(commit, left.value);
    });
  const press = Gesture.Tap().onEnd((e) => {
    'worklet';
    const x = Math.min(maxLeft, Math.max(0, e.x - winW / 2));
    left.set(withTiming(x, { duration: 200 }));
    scheduleOnRN(commit, x);
  });
  const gesture = Gesture.Race(pan, press);

  const windowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: left.value }] }));

  if (!clip) {
    return loading ? (
      <View style={styles.wrap}>
        <Txt style={styles.title}>Momento del Canvas</Txt>
        <Txt style={styles.hint}>Buscando el vídeo oficial…</Txt>
      </View>
    ) : null;
  }
  if (!dur) return null;

  const bins = clip.heat ?? new Array<number>(HEAT_BINS).fill(0.35);
  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Txt style={styles.title}>Momento del Canvas</Txt>
        <Txt style={styles.time}>
          {formatTime(shown)} – {formatTime(Math.min(dur, shown + CANVAS_WINDOW_SEC))}
        </Txt>
      </View>

      <GestureDetector gesture={gesture}>
        <View
          style={styles.strip}
          onLayout={(e) => setW(e.nativeEvent.layout.width)}
          accessibilityRole="adjustable"
          accessibilityLabel="Momento del vídeo que repite el Canvas"
          accessibilityValue={{ text: `Desde ${formatTime(shown)}` }}
        >
          <View style={styles.bars} pointerEvents="none">
            {bins.map((h, i) => (
              <View key={i} style={[styles.bar, { height: 6 + h * (STRIP_H - 18) }]} />
            ))}
          </View>
          {winW ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.window,
                { width: winW, borderColor: colors.accent, backgroundColor: withAlpha(colors.accent, 0.16) },
                windowStyle,
              ]}
            >
              <View style={[styles.handle, { left: 4, backgroundColor: colors.accent }]} />
              <View style={[styles.handle, { right: 4, backgroundColor: colors.accent }]} />
            </Animated.View>
          ) : null}
        </View>
      </GestureDetector>

      <View style={styles.foot}>
        <Txt style={styles.hint}>
          {chosen != null ? 'Elegido por ti' : 'Elegido automáticamente: lo más visto y el estribillo'}
        </Txt>
        {chosen != null ? (
          <Pressable
            onPress={() => {
              tap('select');
              useMedia.getState().setCanvasMoment(track.id, null);
            }}
            hitSlop={8}
            style={styles.reset}
            accessibilityRole="button"
          >
            <Icon name="auto-fix" size={15} color={colors.text} />
            <Txt style={styles.resetText}>Automático</Txt>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 16, gap: 10 },
  head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  title: { fontFamily: fonts.semibold, fontSize: 15.5, color: colors.text },
  time: { fontFamily: fonts.medium, fontSize: 13.5, color: colors.textDim, fontVariant: ['tabular-nums'] },
  strip: {
    height: STRIP_H,
    borderRadius: radius.md,
    backgroundColor: colors.surface2,
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  bars: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    paddingHorizontal: 4,
    paddingBottom: 6,
  },
  bar: { flex: 1, borderRadius: 1.5, backgroundColor: 'rgba(255,255,255,0.26)' },
  window: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderWidth: 2,
    borderRadius: radius.md,
  },
  handle: { position: 'absolute', top: '35%', width: 3, height: '30%', borderRadius: 2 },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  hint: { flex: 1, fontFamily: fonts.regular, fontSize: 12.5, color: colors.textDim },
  reset: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  resetText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.text },
});
