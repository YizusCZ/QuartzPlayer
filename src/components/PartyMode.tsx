/**
 * Modo fiesta: stage lights over the player. Two beams sweep across in the
 * cover's colours, the corners flare on every kick and the frame flashes on
 * the big ones; the artwork itself thumps (it reads `partyBeat`).
 *
 * Everything runs on the UI thread from the analyzer's spectrum (the real one
 * with microphone permission, a simulated beat otherwise): a handful of
 * views, no re-renders while it plays.
 */
import { useEffect } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  cancelAnimation,
  makeMutable,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { acquireAnalyzer, releaseAnalyzer, spectrum } from '@/audio/analyzer';
import { transport } from '@/audio/engine';
import { useVisualizerColors } from '@/lib/useVisualizerColors';

/** 0…1, the kick right now (smoothed): the artwork scales with it. */
export const partyBeat = makeMutable(0);

export function PartyMode() {
  const { width, height } = useWindowDimensions();
  const [c1, c2, c3] = useVisualizerColors();
  const flash = useSharedValue(0);
  const avg = useSharedValue(0.2);
  const sweep = useSharedValue(0);

  useEffect(() => {
    void acquireAnalyzer();
    sweep.value = withRepeat(withTiming(1, { duration: 5200, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => {
      releaseAnalyzer();
      cancelAnimation(sweep);
      partyBeat.value = 0;
    };
  }, [sweep]);

  // Bass from the lowest bands; a kick is a jump well above its running average.
  useFrameCallback((f) => {
    'worklet';
    const s = spectrum.value;
    const playing = transport.value.playing;
    let bass = 0;
    for (let i = 0; i < 6; i++) bass += s[i] ?? 0;
    bass = playing ? bass / 6 : 0;
    avg.value = avg.value * 0.96 + bass * 0.04;
    let kick = Math.max(0, Math.min(1, (bass - avg.value * 0.9) * 3.2));
    // No signal (silent phone, no microphone permission): keep a 120 BPM pulse going.
    if (playing && avg.value < 0.02) {
      const phase = ((f.timestamp / 500) % 1 + 1) % 1;
      kick = Math.pow(1 - phase, 3);
    }
    // Fast attack, slow release.
    partyBeat.value = kick > partyBeat.value ? kick : partyBeat.value * 0.9;
    if (kick > 0.72 && flash.value < 0.2) flash.value = 1;
    else flash.value *= 0.86;
  });

  const beamW = Math.max(width, height) * 0.5;
  const beamL = useAnimatedStyle(() => ({
    opacity: 0.34 + partyBeat.value * 0.5,
    transform: [{ rotate: `${-38 + sweep.value * 56}deg` }],
  }));
  const beamR = useAnimatedStyle(() => ({
    opacity: 0.34 + partyBeat.value * 0.5,
    transform: [{ rotate: `${38 - sweep.value * 56}deg` }],
  }));
  const corners = useAnimatedStyle(() => ({ opacity: 0.25 + partyBeat.value * 0.75 }));
  const frame = useAnimatedStyle(() => ({ opacity: flash.value * 0.9 }));

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* Beams from the bottom corners, crossing over the stage. */}
      <Animated.View
        style={[styles.beam, { width: beamW, height: height * 1.3, left: -beamW * 0.3, bottom: -height * 0.15 }, beamL]}
      >
        <LinearGradient
          colors={['rgba(0,0,0,0)', withA(c1, 0.75), 'rgba(0,0,0,0)']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      <Animated.View
        style={[
          styles.beam,
          { width: beamW, height: height * 1.3, right: -beamW * 0.3, bottom: -height * 0.15 },
          beamR,
        ]}
      >
        <LinearGradient
          colors={['rgba(0,0,0,0)', withA(c3, 0.75), 'rgba(0,0,0,0)']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      {/* Corner flares on the kick. */}
      <Animated.View style={[StyleSheet.absoluteFill, corners]}>
        <LinearGradient
          colors={[withA(c2, 0.7), 'rgba(0,0,0,0)']}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.55, y: 0.4 }}
          style={StyleSheet.absoluteFill}
        />
        <LinearGradient
          colors={[withA(c1, 0.7), 'rgba(0,0,0,0)']}
          start={{ x: 1, y: 1 }}
          end={{ x: 0.45, y: 0.6 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      {/* The frame flashes on the big hits. */}
      <Animated.View style={[StyleSheet.absoluteFill, styles.frame, { borderColor: withA(c3, 0.95) }, frame]} />
    </View>
  );
}

/** "#rrggbb" + alpha → rgba(). */
function withA(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const styles = StyleSheet.create({
  beam: { position: 'absolute', transformOrigin: 'bottom' },
  frame: { borderWidth: 3, borderRadius: 28 },
});
