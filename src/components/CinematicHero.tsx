import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { SoftBlur } from '@/components/ui/SoftBlur';
import { ActivityIndicator, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Artwork } from '@/components/ui/Artwork';
import { FormatBadge, HiResMark } from '@/components/ui/FormatBadge';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Txt } from '@/components/ui/Txt';
import { MotionLoop } from '@/components/visualizers/VideoStage';
import { tap } from '@/lib/haptics';
import { cachedPalette, extractPalette, fallbackPalette, type RGB } from '@/lib/palette';
import type { AudioFormat } from '@/library/types';
import { useAlbumMotion, useArtistMedia } from '@/media/motion';
import { colors, fonts, glassOn, miseOn, radius, withAlpha } from '@/theme';

function rgbToHex([r, g, b]: RGB, scale = 1): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255 * scale)));
  return '#' + [clamp(r), clamp(g), clamp(b)].map((n) => n.toString(16).padStart(2, '0')).join('');
}

function blendRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Extracts a comfortable, low-glare atmospheric surface colour from an artist
 * portrait or album cover, matching Apple Music's soft tinted pages.
 */
export function useAtmosphericPalette(uri?: string) {
  const [loaded, setLoaded] = useState<{ uri: string; palette: RGB[] } | null>(null);

  useEffect(() => {
    if (!uri || cachedPalette(uri)) return;
    let alive = true;
    void extractPalette(uri).then((palette) => {
      if (alive) setLoaded({ uri, palette });
    });
    return () => {
      alive = false;
    };
  }, [uri]);

  const cached = cachedPalette(uri);
  return useMemo(() => {
    const pal = (uri ? (cached ?? (loaded?.uri === uri ? loaded.palette : undefined)) : undefined) ?? fallbackPalette;
    // Harmonise a single continuous colour family so there is never a clash between hero and song list.
    const baseHue = blendRgb(pal[0], pal[1] ?? pal[0], 0.18);
    const primary = blendRgb(baseHue, [0.15, 0.16, 0.2], 0.3);
    const softMidRgb = blendRgb(primary, [0.09, 0.09, 0.12], 0.36);
    const midRgb = blendRgb(primary, [0.06, 0.06, 0.08], 0.64);
    const surface = rgbToHex(primary);
    const softMid = rgbToHex(softMidRgb);
    const mid = rgbToHex(midRgb);
    const deep = glassOn ? 'rgba(12,12,16,0.88)' : miseOn ? 'rgba(6,6,7,0.9)' : '#0B0B0E';
    return { surface, softMid, mid, deep };
  }, [uri, cached, loaded]);
}

export type HeroSecondaryAction = {
  icon: IconName;
  label: string;
  active?: boolean;
  busy?: boolean;
  onPress: () => void;
};

export type FeaturedReleaseProps = {
  eyebrow: string;
  title: string;
  subtitle: string;
  artwork?: string;
  hiRes?: boolean;
  done?: boolean;
  busy?: boolean;
  actionIcon?: IconName;
  actionLabel?: string;
  onPress: () => void;
  onAction?: () => void;
};

/** Full-page gradient wash behind an Artist or Album scroll list. */
export function AtmosphericWash({
  surface,
  softMid,
  mid,
  deep,
}: {
  surface: string;
  softMid?: string;
  mid: string;
  deep: string;
}) {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[surface, softMid ?? surface, mid, deep]}
      locations={[0, 0.38, 0.72, 1]}
      style={StyleSheet.absoluteFill}
    />
  );
}

/**
 * Floating circular buttons over the hero at the top, smoothly gaining a frosted
 * bar and compact title once the user scrolls past the hero heading.
 */
export function FloatingHeroBar({
  title,
  tint,
  scrollY,
  collapseAt = 250,
  right,
}: {
  title: string;
  tint: string;
  scrollY: SharedValue<number>;
  collapseAt?: number;
  right?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const barBg = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [collapseAt - 50, collapseAt + 10], [0, 0.96], Extrapolation.CLAMP),
  }));
  const titleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [collapseAt - 28, collapseAt + 20], [0, 1], Extrapolation.CLAMP),
    transform: [
      {
        translateY: interpolate(scrollY.value, [collapseAt - 28, collapseAt + 20], [8, 0], Extrapolation.CLAMP),
      },
    ],
  }));

  return (
    <View style={[styles.topWrap, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: tint,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: 'rgba(255,255,255,0.14)',
          },
          barBg,
        ]}
      />
      <View style={styles.topRow} pointerEvents="box-none">
        <HeroCircleIcon
          icon="arrow-left"
          label="Atrás"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        />
        <Animated.View style={[styles.stickyTitleWrap, titleStyle]} pointerEvents="none">
          <Txt variant="heading" numberOfLines={1} style={styles.stickyTitle}>
            {title}
          </Txt>
        </Animated.View>
        <View style={styles.topRight} pointerEvents="box-none">
          {right}
        </View>
      </View>
    </View>
  );
}

export function HeroCircleIcon({
  icon,
  label,
  onPress,
  active,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  active?: boolean;
}) {
  return (
    <Pressable
      onPress={() => {
        tap('select');
        onPress();
      }}
      hitSlop={6}
      style={({ pressed }) => [styles.circleBtn, pressed && { opacity: 0.75, transform: [{ scale: 0.95 }] }]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon name={icon} size={21} color={active ? colors.accent : '#FFFFFF'} />
    </Pressable>
  );
}

function SideAction({ action }: { action: HeroSecondaryAction }) {
  return (
    <Pressable
      onPress={() => {
        if (action.busy) return;
        tap('select');
        action.onPress();
      }}
      style={({ pressed }) => [
        styles.sideCircle,
        action.active && { backgroundColor: 'rgba(255,255,255,0.28)', borderColor: 'rgba(255,255,255,0.38)' },
        pressed && { backgroundColor: 'rgba(255,255,255,0.26)', transform: [{ scale: 0.95 }] },
      ]}
      accessibilityRole="button"
      accessibilityLabel={action.label}
    >
      {action.busy ? (
        <ActivityIndicator size="small" color="#FFFFFF" />
      ) : (
        <Icon name={action.icon} size={21} color={action.active ? colors.accent : '#FFFFFF'} />
      )}
    </Pressable>
  );
}

/** Shuffle, a big play and an extra action (and optionally one more on the left), as on album pages. */
export function CircularTransport({
  playing,
  disabled,
  onPlay,
  onShuffle,
  secondary,
  leading,
}: {
  playing?: boolean;
  disabled?: boolean;
  onPlay: () => void;
  onShuffle: () => void;
  secondary?: HeroSecondaryAction;
  leading?: HeroSecondaryAction;
}) {
  return (
    <View style={styles.transportRow}>
      {leading ? <SideAction action={leading} /> : null}
      <Pressable
        onPress={() => {
          tap('select');
          onShuffle();
        }}
        disabled={disabled}
        style={({ pressed }) => [
          styles.sideCircle,
          disabled && { opacity: 0.4 },
          pressed && { backgroundColor: 'rgba(255,255,255,0.26)', transform: [{ scale: 0.95 }] },
        ]}
        accessibilityRole="button"
        accessibilityLabel="Reproducir en aleatorio"
      >
        <Icon name="shuffle-variant" size={21} color="#FFFFFF" />
      </Pressable>

      <Pressable
        onPress={() => {
          tap('medium');
          onPlay();
        }}
        disabled={disabled}
        style={({ pressed }) => [
          styles.playCircle,
          disabled && { opacity: 0.45 },
          pressed && { transform: [{ scale: 0.94 }] },
        ]}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Pausar' : 'Reproducir'}
      >
        <View style={!playing ? { marginLeft: 3 } : undefined}>
          <Icon name={playing ? 'pause' : 'play'} size={32} color="#141417" />
        </View>
      </Pressable>

      {secondary ? (
        <Pressable
          onPress={() => {
            if (secondary.busy) return;
            tap('select');
            secondary.onPress();
          }}
          style={({ pressed }) => [
            styles.sideCircle,
            secondary.active && { backgroundColor: 'rgba(255,255,255,0.28)', borderColor: 'rgba(255,255,255,0.38)' },
            pressed && { backgroundColor: 'rgba(255,255,255,0.26)', transform: [{ scale: 0.95 }] },
          ]}
          accessibilityRole="button"
          accessibilityLabel={secondary.label}
        >
          {secondary.busy ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <Icon name={secondary.icon} size={21} color={secondary.active ? colors.accent : '#FFFFFF'} />
          )}
        </Pressable>
      ) : (
        <View style={{ width: 46 }} />
      )}
    </View>
  );
}

export function FeaturedReleaseCard({ item }: { item: FeaturedReleaseProps }) {
  return (
    <Pressable
      onPress={() => {
        tap('select');
        item.onPress();
      }}
      style={({ pressed }) => [styles.featuredCard, pressed && { backgroundColor: 'rgba(255,255,255,0.16)' }]}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${item.subtitle}`}
    >
      <View>
        <Artwork uri={item.artwork} seed={item.title} size={76} radius={10} />
        {item.hiRes ? (
          <View style={styles.featuredHiRes}>
            <HiResMark size="sm" />
          </View>
        ) : null}
      </View>
      <View style={styles.featuredMeta}>
        <Txt variant="caption" numberOfLines={1} style={styles.featuredEyebrow}>
          {item.eyebrow}
        </Txt>
        <Txt variant="bodyStrong" numberOfLines={1} style={styles.featuredTitle}>
          {item.title}
        </Txt>
        <Txt variant="caption" numberOfLines={1} style={styles.featuredSub}>
          {item.subtitle}
        </Txt>
      </View>
      {item.onAction ? (
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            if (item.busy) return;
            tap('select');
            item.onAction?.();
          }}
          hitSlop={8}
          style={[styles.featuredAction, item.done && { backgroundColor: 'rgba(255,255,255,0.24)' }]}
          accessibilityRole="button"
          accessibilityLabel={item.actionLabel ?? 'Acción rápida'}
        >
          {item.busy ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <Icon name={item.done ? 'check' : (item.actionIcon ?? 'plus')} size={20} color="#FFFFFF" />
          )}
        </Pressable>
      ) : (
        <View style={styles.featuredAction}>
          <Icon name="chevron-right" size={20} color="#FFFFFF" />
        </View>
      )}
    </Pressable>
  );
}

/** Subtle slow Ken-Burns breathing so static portraits feel alive and comfortable. */
function BreathingPortrait({ uri, seed, size }: { uri?: string; seed: string; size: number }) {
  const drift = useSharedValue(0);
  useEffect(() => {
    drift.value = withRepeat(withTiming(1, { duration: 15_000, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [drift]);

  const anim = useAnimatedStyle(() => ({
    transform: [{ scale: 1.02 + drift.value * 0.055 }, { translateY: (0.5 - drift.value) * 8 }],
  }));

  if (!uri) {
    return <Artwork seed={seed} size={size} radius={0} style={StyleSheet.absoluteFill} />;
  }
  return (
    <Animated.View style={[StyleSheet.absoluteFill, anim]}>
      <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
    </Animated.View>
  );
}

/**
 * Full-bleed Apple Music–style Artist Hero:
 * - Plays the artist's looping editorial video when available (e.g. Melanie Martinez)
 * - Falls back to a high-res portrait with gentle breathing motion & optical bottom blur-melt (e.g. LUCK LIFE)
 */
export function ArtistCinematicHeader({
  name,
  subtitle,
  fallbackArtwork,
  surfaceColor,
  scrollY,
  playing,
  disabled,
  onPlay,
  onShuffle,
  secondary,
  featuredRelease,
}: {
  name: string;
  subtitle?: string;
  fallbackArtwork?: string;
  surfaceColor: string;
  scrollY: SharedValue<number>;
  playing?: boolean;
  disabled?: boolean;
  onPlay: () => void;
  onShuffle: () => void;
  secondary?: HeroSecondaryAction;
  featuredRelease?: FeaturedReleaseProps;
}) {
  const { width, height } = useWindowDimensions();
  const heroHeight = Math.min(480, Math.max(390, Math.round(height * 0.52)));
  const artistMedia = useArtistMedia(name);
  const portrait = artistMedia?.artwork ?? fallbackArtwork;
  const videoUri = artistMedia?.video ?? artistMedia?.wideVideo;

  const parallax = useAnimatedStyle(() => {
    const y = scrollY.value;
    const scale = y < 0 ? interpolate(y, [-180, 0], [1.18, 1], Extrapolation.CLAMP) : 1;
    const translateY = y > 0 ? y * 0.32 : y * 0.5;
    return { transform: [{ translateY }, { scale }] };
  });

  return (
    <View style={styles.headerContainer}>
      <View style={{ width, height: heroHeight, overflow: 'hidden' }}>
        <Animated.View style={[StyleSheet.absoluteFill, parallax]}>
          <BreathingPortrait uri={portrait} seed={name} size={Math.max(width, heroHeight)} />
          {videoUri ? <MotionLoop key={videoUri} uri={videoUri} fit="cover" /> : null}
        </Animated.View>

        {/* Subtle top scrim only under status bar */}
        <LinearGradient pointerEvents="none" colors={['rgba(0,0,0,0.34)', 'rgba(0,0,0,0)']} style={styles.topScrim} />

        {/* Pure feather-smooth bottom dissolve — no hard rectangular box over the artist */}
        <LinearGradient
          pointerEvents="none"
          colors={[
            'rgba(0,0,0,0)',
            withAlpha(surfaceColor, 0.2),
            withAlpha(surfaceColor, 0.64),
            withAlpha(surfaceColor, 0.94),
            surfaceColor,
          ]}
          locations={[0, 0.32, 0.66, 0.88, 1]}
          style={styles.bottomMelt}
        />

        <View style={styles.artistTitleBlock} pointerEvents="box-none">
          <Txt style={styles.heroTitle} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.76}>
            {name}
          </Txt>
          {subtitle ? (
            <Txt variant="caption" numberOfLines={2} style={styles.heroSubtitle}>
              {subtitle}
            </Txt>
          ) : null}
        </View>
      </View>

      <View style={styles.controlsSection}>
        {/* Continuous 520px colour skirt extending behind controls, featured release AND Top canciones */}
        <LinearGradient
          pointerEvents="none"
          colors={[
            surfaceColor,
            withAlpha(surfaceColor, 0.86),
            withAlpha(surfaceColor, 0.52),
            withAlpha(surfaceColor, 0.18),
            'rgba(0,0,0,0)',
          ]}
          locations={[0, 0.24, 0.54, 0.82, 1]}
          style={styles.seamlessSkirt}
        />
        <CircularTransport
          playing={playing}
          disabled={disabled}
          onPlay={onPlay}
          onShuffle={onShuffle}
          secondary={secondary}
        />
        {featuredRelease ? <FeaturedReleaseCard item={featuredRelease} /> : null}
      </View>
    </View>
  );
}

/**
 * Immersive Album Header:
 * - When Apple Music has a 3:4 `tall` motion loop, displays a full-bleed animated cover
 *   melting seamlessly into the album's colour atmosphere.
 * - Otherwise displays an elevated rounded cover (animated with `square` motion loop when
 *   available) over a softly blurred atmospheric backdrop.
 */
export function AlbumMotionHeader({
  title,
  artist,
  meta,
  artwork,
  customArtwork,
  format,
  surfaceColor,
  scrollY,
  playing,
  disabled,
  onArtistPress,
  onPlay,
  onShuffle,
  secondary,
  extra,
}: {
  title: string;
  artist?: string;
  meta?: string;
  artwork?: string;
  customArtwork?: string;
  format?: AudioFormat;
  surfaceColor: string;
  scrollY: SharedValue<number>;
  playing?: boolean;
  disabled?: boolean;
  onArtistPress?: () => void;
  onPlay: () => void;
  onShuffle: () => void;
  secondary?: HeroSecondaryAction;
  extra?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const motion = useAlbumMotion(artist, title, { customArtwork });
  const coverUri = customArtwork ?? motion?.artwork ?? artwork;
  const coverMotionUri = !customArtwork ? (motion?.square ?? motion?.tall) : undefined;

  const parallax = useAnimatedStyle(() => {
    const y = scrollY.value;
    const scale = y < 0 ? interpolate(y, [-160, 0], [1.14, 1], Extrapolation.CLAMP) : 1;
    const translateY = y > 0 ? y * 0.25 : y * 0.4;
    return { transform: [{ translateY }, { scale }] };
  });

  // Always preserve true 1:1 uncropped square proportions for album artwork.
  const coverSize = Math.round(Math.min(256, width * 0.65));
  return (
    <View style={styles.headerContainer}>
      <View style={[styles.squareAlbumTop, { paddingTop: insets.top + 54 }]}>
        {coverUri ? (
          <Animated.View style={[StyleSheet.absoluteFill, { overflow: 'hidden' }, parallax]} pointerEvents="none">
            <SoftBlur uri={coverUri} opacity={0.44} transition={0} />
            <LinearGradient
              colors={['rgba(0,0,0,0.22)', withAlpha(surfaceColor, 0.72), surfaceColor]}
              locations={[0, 0.68, 1]}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        ) : null}

        <View style={[styles.coverElevation, { width: coverSize, height: coverSize, borderRadius: radius.lg }]}>
          <View style={{ width: coverSize, height: coverSize, borderRadius: radius.lg, overflow: 'hidden' }}>
            <Artwork
              uri={coverUri}
              fallbackUri={artwork}
              seed={title}
              size={coverSize}
              radius={radius.lg}
              transition={150}
            />
            {coverMotionUri ? <MotionLoop key={coverMotionUri} uri={coverMotionUri} fit="cover" /> : null}
          </View>
        </View>

        <View style={styles.squareMetaBlock}>
          <Txt style={[styles.heroTitle, { fontSize: 26, lineHeight: 31 }]} numberOfLines={2}>
            {title}
          </Txt>
          {artist ? (
            <Pressable
              onPress={onArtistPress}
              disabled={!onArtistPress}
              hitSlop={8}
              style={styles.artistLinkRow}
              accessibilityRole={onArtistPress ? 'button' : 'text'}
            >
              <Txt variant="bodyStrong" numberOfLines={1} style={styles.albumArtistText}>
                {artist}
              </Txt>
              {onArtistPress ? <Icon name="chevron-right" size={18} color="rgba(255,255,255,0.8)" /> : null}
            </Pressable>
          ) : null}
          <View style={styles.albumBadges}>
            {meta ? (
              <Txt variant="caption" numberOfLines={2} style={styles.heroSubtitle}>
                {meta}
              </Txt>
            ) : null}
            {format ? <FormatBadge format={format} /> : null}
          </View>
        </View>
      </View>

      <View style={styles.controlsSection}>
        <LinearGradient
          pointerEvents="none"
          colors={[surfaceColor, withAlpha(surfaceColor, 0.78), withAlpha(surfaceColor, 0.36), 'rgba(0,0,0,0)']}
          locations={[0, 0.25, 0.65, 1]}
          style={styles.seamlessSkirt}
        />
        <CircularTransport
          playing={playing}
          disabled={disabled}
          onPlay={onPlay}
          onShuffle={onShuffle}
          secondary={secondary}
        />
        {extra}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headerContainer: {
    width: '100%',
  },
  topWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    paddingBottom: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  stickyTitleWrap: {
    flex: 1,
    paddingHorizontal: 6,
  },
  stickyTitle: {
    color: '#FFFFFF',
    textAlign: 'center',
    fontSize: 17,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  circleBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(18,18,24,0.48)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 96,
  },
  bottomMelt: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 175,
  },
  seamlessSkirt: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: 520,
  },
  artistTitleBlock: {
    position: 'absolute',
    left: 20,
    right: 20,
    bottom: 10,
    alignItems: 'center',
    gap: 4,
  },
  heroTitle: {
    fontFamily: fonts.bold,
    fontSize: 32,
    lineHeight: 37,
    color: '#FFFFFF',
    textAlign: 'center',
    letterSpacing: -0.3,
    textShadowColor: 'rgba(0,0,0,0.38)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 8,
  },
  heroSubtitle: {
    color: 'rgba(255,255,255,0.78)',
    textAlign: 'center',
    fontSize: 13,
  },
  controlsSection: {
    position: 'relative',
    paddingTop: 10,
    paddingBottom: 12,
    gap: 16,
  },
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
    paddingVertical: 4,
  },
  sideCircle: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 14,
    elevation: 8,
  },
  featuredCard: {
    marginHorizontal: 16,
    padding: 12,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
  },
  featuredHiRes: {
    position: 'absolute',
    right: 4,
    bottom: 4,
  },
  featuredMeta: {
    flex: 1,
    gap: 2,
  },
  featuredEyebrow: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 12,
    fontFamily: fonts.medium,
  },
  featuredTitle: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  featuredSub: {
    color: 'rgba(255,255,255,0.74)',
    fontSize: 13,
  },
  featuredAction: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  squareAlbumTop: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingBottom: 10,
    gap: 18,
  },
  coverElevation: {
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowOffset: { width: 0, height: 14 },
    shadowRadius: 24,
    elevation: 16,
    backgroundColor: colors.surface2,
  },
  squareMetaBlock: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
  artistLinkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  albumArtistText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  albumBadges: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 2,
  },
});
