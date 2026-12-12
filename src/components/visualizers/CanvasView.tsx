/**
 * Spotify Canvas–inspired full-screen vertical visual stage ("Canvas"):
 *  1. Your own short video clip or animated GIF (per track or global).
 *  2. Extended 15s highlight from the song's official music video or official
 *     visualizer, anchored to YouTube's "Most Replayed" ("más vistas") peak.
 *  3. Album motion video / visualizer (Apple Music tall 3:4 / 9:16 or square loop)
 *     whenever no official clip/visualizer exists for the song.
 *  4. Artist editorial motion video fallback.
 *  5. Multi-depth floating parallax artwork fallback when offline.
 *
 * Also provides `LiveCanvasLyric`, which floats the currently sung lyric line
 * right above the song info deck — just like Spotify's live Canvas lyrics.
 */
import { SoftBlur } from '@/components/ui/SoftBlur';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  cancelAnimation,
  Easing,
  FadeInDown,
  FadeOutUp,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { usePlaybackClock } from '@/audio/clock';
import { AmbientBackdrop } from '@/components/AmbientBackdrop';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { isImageBackground } from '@/lib/userMedia';
import type { Track } from '@/library/types';
import { loadLyrics } from '@/lyrics/loader';
import { type LyricLine } from '@/lyrics/lrc';
import { cachedClip, canvasStart, warmClip } from '@/media/canvasClips';
import { useArtistMedia, useMotionArt } from '@/media/motion';
import { useOfflineTrackId } from '@/catalog/ytDownloads';
import { useMedia } from '@/store/media';
import { useSettings } from '@/store/settings';
import { fonts } from '@/theme';
import { CanvasLookOverlay, lookFilter } from './CanvasLook';
import { CanvasHighlightLoop, useOfficialCanvasClip, useTrackVideo } from './VideoStage';

function findLineIndex(starts: number[], t: number): number {
  'worklet';
  let lo = 0;
  let hi = starts.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Single-line live synced lyric floating above the song title in Canvas mode
 * (e.g. "Will you be with me when I take this little leap"). Tapping opens Letras.
 */
export function LiveCanvasLyric({ track, onPress }: { track: Track; onPress: () => void }) {
  const online = useSettings((s) => s.onlineLyrics);
  const [loaded, setLoaded] = useState<{ id: string; lines: LyricLine[] } | null>(null);
  const clock = usePlaybackClock();
  const [activeIdx, setActiveIdx] = useState(-1);

  useEffect(() => {
    const ctrl = new AbortController();
    void loadLyrics(track, ctrl.signal).then((res) => {
      if (!ctrl.signal.aborted && res.kind === 'synced') {
        setLoaded({ id: track.id, lines: res.lines });
      }
    });
    return () => ctrl.abort();
  }, [track, online]);

  const lines = useMemo(() => (loaded?.id === track.id ? loaded.lines : []), [loaded, track.id]);
  const starts = useMemo(() => lines.map((l) => l.start), [lines]);

  useAnimatedReaction(
    () => (starts.length ? findLineIndex(starts, clock.value + 0.2) : -1),
    (idx, prev) => {
      if (idx !== prev) scheduleOnRN(setActiveIdx, idx);
    },
  );

  const text = activeIdx >= 0 ? lines[activeIdx]?.text?.trim() : '';
  if (!text) return null;

  return (
    <Pressable
      onPress={() => {
        tap('select');
        onPress();
      }}
      hitSlop={8}
      style={styles.lyricWrap}
      accessibilityRole="button"
      accessibilityLabel={`Letra: ${text}. Toca para abrir letras completas`}
    >
      <Animated.View
        key={`${track.id}:${activeIdx}`}
        entering={FadeInDown.duration(260).easing(Easing.out(Easing.cubic))}
        exiting={FadeOutUp.duration(180)}
      >
        <Txt numberOfLines={2} style={styles.lyricText}>
          {text}
        </Txt>
      </Animated.View>
    </Pressable>
  );
}

/**
 * What the Canvas shows before (or without) its footage: the cover, blurred
 * and slowly pushing in like an establishing shot. While footage is on its
 * way, letterbox bars frame it and a faint band of light crosses it; when
 * the clip arrives the bars open and it fades in over this.
 */
function CanvasWaiting({
  track,
  width,
  height,
  waiting,
}: {
  track: Track;
  width: number;
  height: number;
  /** Footage is being looked up or buffered. */
  waiting: boolean;
}) {
  const drift = useSharedValue(0);
  const sweep = useSharedValue(0);
  const bars = useSharedValue(waiting ? 1 : 0);
  useEffect(() => {
    drift.value = withRepeat(withTiming(1, { duration: 14_000, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [drift]);
  useEffect(() => {
    bars.value = withTiming(waiting ? 1 : 0, { duration: waiting ? 500 : 900, easing: Easing.out(Easing.cubic) });
    if (waiting) {
      sweep.value = 0;
      sweep.value = withRepeat(withTiming(1, { duration: 3400, easing: Easing.inOut(Easing.quad) }), -1, false);
    } else {
      cancelAnimation(sweep);
      sweep.value = withTiming(0, { duration: 300 });
    }
  }, [waiting, bars, sweep]);

  const push = useAnimatedStyle(() => ({
    transform: [
      { scale: 1.12 + drift.value * 0.1 },
      { translateX: (drift.value - 0.5) * 22 },
      { translateY: (0.5 - drift.value) * 14 },
    ],
  }));
  const bar = Math.round(height * 0.075);
  const topBar = useAnimatedStyle(() => ({ transform: [{ translateY: -bar * (1 - bars.value) }] }));
  const bottomBar = useAnimatedStyle(() => ({ transform: [{ translateY: bar * (1 - bars.value) }] }));
  const light = useAnimatedStyle(() => ({
    opacity: waiting ? 0.09 : 0,
    transform: [{ translateX: -width + sweep.value * width * 2 }, { rotate: '18deg' }],
  }));

  const side = Math.max(width, height);
  return (
    <View style={[StyleSheet.absoluteFill, styles.center, { overflow: 'hidden', backgroundColor: '#050506' }]}>
      {track.artwork ? (
        <Animated.View style={[{ width: side, height: side }, push]}>
          <SoftBlur uri={track.artwork} />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(5,5,6,0.42)' }]} />
        </Animated.View>
      ) : (
        <AmbientBackdrop uri={track.artwork} dim={0.3} />
      )}
      <Animated.View
        pointerEvents="none"
        style={[styles.lightBand, { height: height * 1.6, top: -height * 0.3 }, light]}
      >
        <LinearGradient
          colors={['rgba(255,255,255,0)', 'rgba(255,255,255,1)', 'rgba(255,255,255,0)']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.letterbox, { top: 0, height: bar }, topBar]} />
      <Animated.View pointerEvents="none" style={[styles.letterbox, { bottom: 0, height: bar }, bottomBar]} />
    </View>
  );
}

const NO_TRACK: Track = {
  id: '',
  uri: '',
  filename: '',
  folder: '',
  title: '',
  artist: '',
  album: '',
  duration: 0,
  format: { codec: 'MP3' } as Track['format'],
  addedAt: 0,
  mtime: 0,
  source: 'device',
};

/**
 * Whether this song has anything to show as a Canvas (its own video, the
 * official clip, a saved or cached clip, motion artwork): 'none' once every
 * lookup is done and empty. The player then stays on the cover.
 */
export function useCanvasState(maybe: Track | undefined): 'pending' | 'ready' | 'none' {
  const track = maybe ?? NO_TRACK;
  const { own } = useTrackVideo(track);
  const motionArtEnabled = useSettings((s) => s.motionArt);
  const { clip, loading, pick } = useOfficialCanvasClip(track, !own && motionArtEnabled, true);
  const motion = useMotionArt(track);
  const artistMedia = useArtistMedia(track.artist);
  // A downloaded YouTube song keeps its `yt:` id in lists: its Canvas was saved under the file's.
  const offlineId = useOfflineTrackId(track);
  const saved = useMedia((s) => s.canvasFiles?.[track.id] ?? s.canvasFiles?.[offlineId]);
  if (own || clip?.url || saved || motion?.tall || motion?.square || artistMedia?.video) return 'ready';
  if (pick && cachedClip(pick.videoId, canvasStart(pick.start, pick.duration))) return 'ready';
  if (!maybe) return 'pending';
  if (!motionArtEnabled) return 'none';
  return loading ? 'pending' : 'none';
}

export function CanvasView({
  track,
  width,
  height,
  active = true,
}: {
  track: Track;
  width: number;
  height: number;
  /** False while the player is still sliding in: look the clip up, don't play it yet. */
  active?: boolean;
}) {
  const { own } = useTrackVideo(track);
  const motionArtEnabled = useSettings((s) => s.motionArt);
  const {
    clip: officialClip,
    loading: clipLoading,
    pick,
  } = useOfficialCanvasClip(track, !own && motionArtEnabled, true);
  const motion = useMotionArt(track);
  const artistMedia = useArtistMedia(track.artist);

  const isGifOrStill = !!own && isImageBackground(own);
  // Priority: 1) User video/GIF -> 2) Official song video/visualizer (15s most-replayed peak)
  // -> 3) Album motion visualizer (tall/square) -> 4) Artist editorial motion -> 5) Parallax cover
  const albumMotionUri = motion?.tall ?? motion?.square ?? null;
  // The moment you picked by hand beats the automatic one.
  const chosen = useMedia((s) => s.canvasMoments?.[track.id]);
  const quality = useSettings((s) => s.canvasQuality ?? 'balanced');
  // A clip saved with the download (offline), unless you have since picked another moment.
  // A downloaded YouTube song keeps its `yt:` id in lists: its Canvas was saved under the file's.
  const offlineId = useOfflineTrackId(track);
  const saved = useMedia((s) => s.canvasFiles?.[track.id] ?? s.canvasFiles?.[offlineId]);
  const savedUri = useMemo(() => {
    if (!saved || (chosen != null && Math.abs(chosen - saved.start) > 1)) return null;
    try {
      return new File(saved.uri).exists ? saved.uri : null;
    } catch {
      return null;
    }
  }, [saved, chosen]);
  // The window already cut to disk on an earlier play (or ahead of time, as the next song).
  const start = pick ? canvasStart(chosen ?? pick.start, pick.duration) : undefined;
  const localUri = useMemo(
    () => (pick && start != null ? cachedClip(pick.videoId, start) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the quality picks the file
    [pick, start, quality],
  );
  const fileUri = savedUri ?? localUri;
  const loopUri = own ?? fileUri ?? officialClip?.url ?? albumMotionUri ?? artistMedia?.video ?? null;
  const isWindowedMv = !own && !fileUri && !!officialClip?.url && loopUri === officialClip.url;
  const look = useSettings((s) => s.canvasLook ?? 'none');
  const moment = chosen ?? officialClip?.peakStart;
  const [readyUri, setReadyUri] = useState<string | null>(null);
  const ready = !!loopUri && readyUri === loopUri;
  // Streaming this time: once it plays, cut its window to disk so next time starts at once.
  useEffect(() => {
    if (ready && isWindowedMv && pick && start != null) warmClip(pick.videoId, start);
  }, [ready, isWindowedMv, pick, start]);
  // Keep the waiting shot under the clip until its fade-in has finished, then drop it.
  const [coveredUri, setCoveredUri] = useState<string | null>(null);
  const covered = ready && coveredUri === loopUri;
  useEffect(() => {
    if (!ready || !loopUri) return;
    const t = setTimeout(() => setCoveredUri(loopUri), 1200);
    return () => clearTimeout(t);
  }, [ready, loopUri]);
  // Stable across renders: the loop reports readiness from an effect keyed on it.
  const onLoopReady = useCallback(
    (shown: boolean) => {
      if (shown && loopUri) setReadyUri(loopUri);
    },
    [loopUri],
  );

  return (
    <View style={{ width, height, backgroundColor: '#08080A', overflow: 'hidden' }}>
      {/* The whole shot is graded as one: the waiting frame and the footage. The
          graded layer is opaque, so Android's colour matrix never tints empty pixels. */}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, look !== 'none' && { backgroundColor: '#08080A', filter: lookFilter(look) }]}
      >
        {/* Seamless living fallback underneath until the video/GIF paints its first frame */}
        {!covered ? (
          <CanvasWaiting track={track} width={width} height={height} waiting={clipLoading || (!!loopUri && !ready)} />
        ) : null}
        {!active ? null : isGifOrStill && own ? (
          <Image
            source={{ uri: own }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            autoplay
            transition={240}
            onDisplay={() => setReadyUri(own)}
          />
        ) : loopUri ? (
          <CanvasHighlightLoop
            key={loopUri}
            uri={loopUri}
            windowLoop={isWindowedMv}
            peakStart={isWindowedMv ? moment : undefined}
            onReady={onLoopReady}
          />
        ) : null}
      </View>
      {ready ? <CanvasLookOverlay key={look} look={look} height={height} /> : null}

      {/* Soft cinematic scrims so top context and bottom controls stay effortlessly readable */}
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(6,6,10,0.48)', 'rgba(6,6,10,0)', 'rgba(6,6,10,0.14)', 'rgba(6,6,10,0.82)']}
        locations={[0, 0.18, 0.56, 1]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  letterbox: { position: 'absolute', left: 0, right: 0, backgroundColor: '#000' },
  lightBand: { position: 'absolute', left: 0, width: '55%' },
  lyricWrap: {
    paddingVertical: 4,
    alignSelf: 'flex-start',
    maxWidth: '94%',
  },
  lyricText: {
    fontFamily: fonts.bold,
    fontSize: 19,
    lineHeight: 24,
    color: '#FFFFFF',
    letterSpacing: -0.2,
    textShadowColor: 'rgba(0,0,0,0.55)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 8,
  },
});
