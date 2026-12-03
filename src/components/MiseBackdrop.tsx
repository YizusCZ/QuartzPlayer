/**
 * Mise: every screen sits in a dark auditorium where what is playing is
 * projected, heavily diffused, behind the content, and dissolves to the next
 * cover when the song changes. Vignette and a falloff to black at the top and
 * bottom finish the frame.
 *
 * It is completely still: anything moving behind a screen makes the whole
 * screen redraw every frame, so the projection only changes when the song
 * does. Only the focused screen follows the player; buried ones keep their
 * last frame.
 */
import { memo, useEffect } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { trackById, useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { colors, withAlpha } from '@/theme';

let lastArtwork: string | undefined;

function useProjection(live: boolean) {
  const id = usePlayer((s) => (live ? currentTrackId(s) : undefined));
  const artwork = useLibrary((s) => (live && id ? trackById(s, id)?.artwork : undefined));
  useEffect(() => {
    if (artwork) lastArtwork = artwork;
  }, [artwork]);
  return artwork ?? lastArtwork;
}

export const MiseBackdrop = memo(function MiseBackdrop({
  artwork: override,
}: {
  /** Project this cover instead of what the player is playing; null projects nothing. */
  artwork?: string | null;
}) {
  const focused = useIsFocused();
  const { width, height } = useWindowDimensions();
  const playing = useProjection(focused && override === undefined);
  const artwork = override === undefined ? playing : (override ?? undefined);

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.base]}>
      {/* The projection: the cover, out of focus, as light rather than picture. */}
      <View style={[StyleSheet.absoluteFill, styles.projection]}>
        {artwork ? (
          // A tiny, lightly blurred thumbnail stretched over the screen: the GPU's
          // scaling does the rest of the blur, for a fraction of a full-size blur.
          <View style={[StyleSheet.absoluteFill, styles.center]}>
            <Image
              source={{ uri: artwork }}
              style={[styles.thumb, { transform: [{ scaleX: width / THUMB }, { scaleY: height / THUMB }] }]}
              contentFit="cover"
              blurRadius={3}
              transition={{ duration: 1100, effect: 'cross-dissolve' }}
              cachePolicy="memory-disk"
            />
          </View>
        ) : (
          // Nothing playing yet: an empty screen catching the projector's warm spill.
          <LinearGradient
            colors={[withAlpha(colors.accent, 0.32), 'rgba(255,236,210,0.06)', 'rgba(0,0,0,0)']}
            locations={[0, 0.45, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        )}
      </View>

      {/* House lights down: the frame falls off to black at the top and bottom… */}
      <LinearGradient
        colors={['rgba(6,6,7,0.78)', 'rgba(6,6,7,0.28)', 'rgba(6,6,7,0.5)', 'rgba(6,6,7,0.94)']}
        locations={[0, 0.3, 0.66, 1]}
        style={StyleSheet.absoluteFill}
      />
      {/* …and at the sides. */}
      <LinearGradient
        // Gentle and wide: the light just falls off toward the walls, no dark bands.
        colors={[
          'rgba(0,0,0,0.3)',
          'rgba(0,0,0,0.12)',
          'rgba(0,0,0,0)',
          'rgba(0,0,0,0)',
          'rgba(0,0,0,0.12)',
          'rgba(0,0,0,0.3)',
        ]}
        locations={[0, 0.18, 0.42, 0.58, 0.82, 1]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

/** Thumbnail side in dp: small enough to decode and blur almost for free. */
const THUMB = 24;

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  thumb: { width: THUMB, height: THUMB },
  base: { backgroundColor: colors.base, overflow: 'hidden' },
  // Scaled up so the blur's soft edges stay off screen.
  projection: { opacity: 0.62, transform: [{ scale: 1.3 }] },
});
