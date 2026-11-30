import { memo, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { cachedPalette, extractPalette, fallbackPalette, type RGB } from '@/lib/palette';
import { trackById, useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { colors } from '@/theme';

const css = ([r, g, b]: RGB, light: number, alpha = 1) =>
  `rgba(${Math.round(r * 255 * light)},${Math.round(g * 255 * light)},${Math.round(b * 255 * light)},${alpha})`;

let lastPalette: RGB[] = fallbackPalette;

function ActiveArtworkWatcher({ onPalette }: { onPalette: (p: RGB[]) => void }) {
  const id = usePlayer(currentTrackId);
  const artwork = useLibrary((s) => trackById(s, id)?.artwork);

  useEffect(() => {
    if (!artwork) return;
    const hit = cachedPalette(artwork);
    if (hit) {
      lastPalette = hit;
      onPalette(hit);
      return;
    }
    let live = true;
    void extractPalette(artwork).then((palette) => {
      lastPalette = palette;
      if (live) onPalette(palette);
    });
    return () => {
      live = false;
    };
  }, [artwork, onPalette]);

  return null;
}

/**
 * Liquid Glass backdrop: deep, luminous colour field tinted by the playing cover.
 * Only the focused screen subscribes to player/library changes; buried stack screens
 * freeze their last palette with zero re-renders and minimal GPU overdraw.
 */
export const GlassBackdrop = memo(function GlassBackdrop() {
  const focused = useIsFocused();
  const [palette, setPalette] = useState<RGB[]>(() => lastPalette);

  const c = (i: number) => palette[i % palette.length];
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.base }]}>
      {focused ? <ActiveArtworkWatcher onPalette={setPalette} /> : null}
      <LinearGradient
        colors={[css(c(0), 0.56), css(c(1), 0.32), css(c(2), 0.16)]}
        locations={[0, 0.52, 1]}
        start={{ x: 0.08, y: 0 }}
        end={{ x: 0.92, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        colors={['rgba(255,255,255,0.085)', 'rgba(255,255,255,0)', css(c(3), 0.52, 0.26)]}
        locations={[0, 0.3, 1]}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});
