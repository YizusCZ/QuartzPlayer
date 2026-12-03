import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { playbackTime } from '@/audio/clock';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Player, transport } from '@/audio/engine';
import { trackById, useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { colors, glassOn, miseOn, useAccent } from '@/theme';
import { Artwork } from './ui/Artwork';
import { FormatBadge } from './ui/FormatBadge';
import { IconButton } from './ui/IconButton';
import { songHidden, useGame, useJam } from '@/jam/store';
import { useTourRef } from './tour/Tour';
import { Icon } from './ui/Icon';
import { Txt } from './ui/Txt';

export const MINI_PLAYER_HEIGHT = 68;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
/** Cambio de canción: fundido corto (sólo tras el montaje, ver abajo). */
const SWAP = FadeIn.duration(240);

/** `lift`: how far above the bottom edge it floats (over the tab bar); safe area included. */
export function MiniPlayer({ lift }: { lift?: number } = {}) {
  useAccent();
  const insets = useSafeAreaInsets();
  const id = usePlayer(currentTrackId);
  const playing = usePlayer((s) => s.playing);
  // Progress runs on the UI thread: no re-render of the bar 4×/s on every screen.
  const progress = useAnimatedStyle(() => {
    const t = transport.value;
    return { transform: [{ scaleX: t.duration > 0 ? Math.min(1, playbackTime() / t.duration) : 0 }] };
  });
  const track = useLibrary((s) => trackById(s, id));
  const tourRef = useTourRef('mini');
  const inJam = useJam((s) => s.status === 'joined');
  // Guess the song in a room: the answer stays hidden until it is revealed.
  const hidden = useGame((s) => songHidden(s.game));
  // Al pulsar, la barra se hunde un poco (hilo de UI, sin renders).
  const press = useSharedValue(0);
  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.018 * press.value }] }));
  // Cada pantalla monta su propio mini reproductor: el fundido sólo se usa
  // cuando cambia la canción, nunca al montar.
  const [firstId] = useState(id);
  if (!track) return null;
  const title = hidden ? 'Canción misteriosa' : track.title;

  return (
    // No entering animation: every screen mounts its own mini player, and a
    // fade-in on each push read as lag.
    <Animated.View ref={tourRef} style={[styles.wrap, { paddingBottom: lift != null ? lift + 8 : insets.bottom + 8 }]}>
      <AnimatedPressable
        style={[styles.bar, pressStyle]}
        onPressIn={() => press.set(withTiming(1, { duration: 90 }))}
        onPressOut={() => press.set(withSpring(0, { damping: 14, stiffness: 260 }))}
        onPress={() => router.push('/player')}
        accessibilityRole="button"
        accessibilityLabel={`Abrir reproductor: ${title}`}
      >
        <Animated.View style={[styles.progress, { backgroundColor: colors.accent }, progress]} />
        <Animated.View
          key={id}
          entering={id !== firstId ? SWAP : undefined}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}
        >
          <Artwork uri={hidden ? undefined : track.artwork} seed={hidden ? '?' : track.album} size={44} radius={6} />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="bodyStrong" numberOfLines={1}>
              {title}
            </Txt>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {inJam ? <Icon name="account-group" size={15} color={colors.accent} /> : null}
              <FormatBadge format={track.format} compact />
              <Txt variant="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
                {hidden ? 'Adivina la canción' : track.artist}
              </Txt>
            </View>
          </View>
        </Animated.View>
        <IconButton
          icon={playing ? 'pause' : 'play'}
          size={28}
          label={playing ? 'Pausar' : 'Reproducir'}
          onPress={Player.toggle}
        />
        <IconButton icon="skip-next" size={26} label="Siguiente" onPress={Player.next} />
      </AnimatedPressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 10 },
  bar: {
    height: MINI_PLAYER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 12,
    paddingRight: 4,
    borderRadius: miseOn ? 14 : 20,
    backgroundColor: colors.floatingBar,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: glassOn ? 'rgba(255,255,255,0.22)' : miseOn ? 'rgba(255,248,236,0.12)' : colors.line,
    shadowColor: '#000',
    shadowOpacity: 0.34,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  progress: { position: 'absolute', left: 0, bottom: 0, height: 2, width: '100%', transformOrigin: 'left' },
});
