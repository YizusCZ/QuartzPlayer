import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { LinearGradient } from 'expo-linear-gradient';
import {
  Gesture,
  GestureDetector,
  type GestureStateManager,
  type GestureTouchEvent,
} from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  FadeIn,
  FadeInDown,
  FadeOut,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { acquireAnalyzer, rearmAnalyzer, releaseAnalyzer, type AnalyzerMode } from '@/audio/analyzer';
import { playbackTime } from '@/audio/clock';
import { NIGHTCORE_RATE, Player, SLOWED_RATE, transport } from '@/audio/engine';
import {
  confirmDeleteDownloads,
  downloadYt,
  useYtDownloads,
  useYtInLibrary,
  ytInLibrary,
  type YtDownloadItem,
} from '@/catalog/ytDownloads';
import { clearFx, FX, FX_PRESETS, fxSupported, toggleFx } from '@/audio/fx';
import { CassetteAOD } from '@/components/cassette/CassetteAOD';
import { CassetteView } from '@/components/cassette/CassetteView';
import { AmbientBackdrop } from '@/components/AmbientBackdrop';
import { AudioRouteChip, AudioRoutePanel } from '@/components/AudioRouteChip';
import { GlassBackdrop } from '@/components/GlassBackdrop';
import { CanvasMomentPicker } from '@/components/CanvasMomentPicker';
import { CanvasLookPicker } from '@/components/visualizers/CanvasLook';
import { prefetchCanvas } from '@/media/canvasPicker';
import { PlayerDetails } from '@/components/PlayerInsights';
import { QualityPanel } from '@/components/QualityPanel';
import { Artwork } from '@/components/ui/Artwork';
import { FormatBadge } from '@/components/ui/FormatBadge';
import { Icon, type IconName } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { Marquee } from '@/components/ui/Marquee';
import { SeekBar } from '@/components/ui/SeekBar';
import { Sheet, SheetItem, SheetTitle } from '@/components/ui/Sheet';
import { Txt } from '@/components/ui/Txt';
import { CanvasView, LiveCanvasLyric, useCanvasState } from '@/components/visualizers/CanvasView';
import { ScopeView } from '@/components/visualizers/ScopeView';
import { MotionCover, prefetchYouTubeVideo, VideoStage } from '@/components/visualizers/VideoStage';
import { HelpButton, TourTarget, useTourActive, useTourRef } from '@/components/tour/Tour';
import { songHidden, useGame, useJam } from '@/jam/store';
import { Gem } from '@/components/ui/Gem';
import { PartyMode, partyBeat } from '@/components/PartyMode';
import { confirmDeleteTrack } from '@/library/deleteTrack';
import { LyricsView } from '@/components/visualizers/LyricsView';
import { LedView, MirrorView, RadialView, SpectrumView } from '@/components/visualizers/SpectrumView';
import { tierOf } from '@/library/quality';
import { formatTime, type Track } from '@/library/types';
import { useSkinList } from '@/components/cassette/customSkins';
import { isBuiltinSkin, type CassetteSkinId } from '@/components/cassette/skins';
import { VUMeterView } from '@/components/visualizers/VUMeterView';
import { tap } from '@/lib/haptics';
import { openUnifiedAlbum, openUnifiedArtist } from '@/lib/unifiedCatalog';
import { useAppActive } from '@/lib/useAppActive';
import { trackById, useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { useSettings, VISUALIZERS, type PlayerMode } from '@/store/settings';
import { MODES } from '@/lib/modes';
import { useEq } from '@/store/eq';
import { useStems } from '@/audio/stems';
import { SplicePhase } from '../../modules/quartz-stems';
import { useUI } from '@/store/ui';
import { useMedia } from '@/store/media';
import { forgetUserFile, pick } from '@/lib/userMedia';
import { colors, fonts, glassEdge, glassOn, radius, useAccent, withAlpha } from '@/theme';

type Mode = PlayerMode;
const HIDE_AFTER = 4200;
/** When the controls last appeared or hid (one player screen at a time). */
let lastChromeFlip = 0;

/** How much of the details panel peeks under the controls, inviting a scroll. */
const PEEK = 60;
const RATES = [0.75, 0.9, 1, 1.1, 1.25, 1.5];
const SLEEP = [15, 30, 45, 60, 90];

const PlayerDownloadButton = memo(function PlayerDownloadButton({ track }: { track: Track }) {
  const videoId = track.uri.replace(/^yt:/, '');
  const dlState = useYtDownloads((s) => s.items[videoId]);
  const inLib = useYtInLibrary(videoId);
  const isDone = inLib || dlState?.status === 'done';
  const isBusy =
    !inLib && (dlState?.status === 'downloading' || dlState?.status === 'resolving' || dlState?.status === 'queued');
  const showToast = useUI((s) => s.showToast);
  const pct = dlState?.status === 'downloading' && dlState.progress != null ? Math.round(dlState.progress * 100) : null;

  const handlePress = () => {
    if (isDone) {
      tap('select');
      confirmDeleteDownloads([videoId], { title: track.title, artwork: track.artwork });
      return;
    }
    if (isBusy) {
      showToast(pct != null ? `Guardando en tu biblioteca… ${pct}%` : 'Guardando en tu biblioteca local…');
      return;
    }
    tap('medium');
    const item: YtDownloadItem = {
      videoId,
      title: track.title,
      artist: track.artist,
      album: track.album,
      thumbnail: track.artwork,
      duration: track.duration,
    };
    downloadYt([item]);
    showToast('Guardando en tu biblioteca local…');
  };

  if (isBusy) {
    return (
      <Pressable
        onPress={handlePress}
        style={styles.playerDlBtn}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Guardando en tu biblioteca local"
      >
        {pct != null ? (
          <Txt variant="mono" style={{ color: colors.accent }}>
            {pct}%
          </Txt>
        ) : (
          <ActivityIndicator size="small" color={colors.accent} />
        )}
      </Pressable>
    );
  }

  return (
    <IconButton
      icon={isDone ? 'check-circle' : 'download-outline'}
      color={isDone ? colors.accent : 'rgba(255,255,255,0.86)'}
      label={isDone ? 'Guardada en tu biblioteca: tocar para quitarla' : 'Guardar en biblioteca local'}
      size={22}
      onPress={handlePress}
    />
  );
});

/** Guess the song in a room: the player would give the answer away. */
export default function PlayerScreen() {
  const hidden = useGame((s) => songHidden(s.game));
  return hidden ? <HiddenSong /> : <PlayerView />;
}

function HiddenSong() {
  useAccent();
  return (
    <View style={hiddenStyles.wrap}>
      <Icon name="help-circle" size={64} color={colors.accent} />
      <Txt variant="title" style={{ textAlign: 'center' }}>
        Canción misteriosa
      </Txt>
      <Txt variant="caption" style={{ textAlign: 'center' }}>
        Estás jugando Adivina la canción: el reproductor vuelve cuando se revele.
      </Txt>
      <Pressable
        onPress={() => router.back()}
        style={[hiddenStyles.btn, { backgroundColor: colors.accent }]}
        accessibilityRole="button"
      >
        <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
          Volver a la sala
        </Txt>
      </Pressable>
    </View>
  );
}

const hiddenStyles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32, backgroundColor: colors.base },
  btn: { marginTop: 8, paddingHorizontal: 28, height: 50, borderRadius: 25, justifyContent: 'center' },
});

function PlayerView() {
  useAccent();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  const id = usePlayer(currentTrackId);
  const track = useLibrary((s) => trackById(s, id));
  const fav = useLibrary((s) => (id ? !!s.favorites[id] : false));
  const playing = usePlayer((s) => s.playing);
  const index = usePlayer((s) => s.index);
  const total = usePlayer((s) => s.queue.length);
  const loadSeq = usePlayer((s) => s.loadSeq);
  const lastVisualizer = useSettings((x) => x.lastVisualizer);
  const autoVisualizer = useSettings((x) => x.autoVisualizer);
  const keepAwake = useSettings((x) => x.keepAwake);
  const quickModes = useSettings((x) => x.quickModes);
  const aodEnabled = useSettings((x) => x.cassetteAod);
  const aodDelay = useSettings((x) => x.cassetteAodDelay);
  const coverShape = useSettings((x) => x.coverShape);

  useEffect(() => prefetchYouTubeVideo(track), [track?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Canvas of this song and the next one is looked up ahead, so switching songs shows it at once.
  const nextId = usePlayer((s) => s.queue[s.index + 1]);
  const motionArt = useSettings((x) => x.motionArt);
  useEffect(() => {
    if (!motionArt) return;
    const lib = useLibrary.getState();
    prefetchCanvas(track ?? undefined);
    // The next song's Canvas is cut to disk ahead of time, so it starts at once.
    const t = setTimeout(() => prefetchCanvas(nextId ? trackById(lib, nextId) : undefined, { cut: true }), 2500);
    return () => clearTimeout(t);
  }, [track?.id, nextId, motionArt]); // eslint-disable-line react-hooks/exhaustive-deps

  const jamCode = useJam((s) => (s.status === 'joined' ? s.code : null));
  const jamMembers = useJam((s) => s.members);
  const jamFaces = useMemo(() => jamMembers.filter((m) => !m.away).slice(0, 3), [jamMembers]);
  const rightRef = useTourRef('player.right');
  const stageRef = useTourRef('player.stage');
  const toolsRef = useTourRef('player.tools');

  const { mode: startMode } = useLocalSearchParams<{ mode?: Mode }>();
  const [mode, setMode] = useState<Mode>(startMode ?? (autoVisualizer ? lastVisualizer : 'canvas'));
  const [side, setSide] = useState<'A' | 'B'>('A');
  const [coverStage, setCoverStage] = useState({ w: 0, h: 0 });
  const [immersiveStage, setImmersiveStage] = useState({ w: 0, h: 0 });
  /** Height of the control deck (with its fade), so stages end right above it. */
  const [deckH, setDeckH] = useState(0);
  const [chrome, setChrome] = useState(true);
  const [sheet, setSheet] = useState<
    'none' | 'studio' | 'speed' | 'sleep' | 'more' | 'quality' | 'modes' | 'route' | 'fx' | 'video' | 'skins'
  >('none');
  const [analyzer, setAnalyzer] = useState<AnalyzerMode>('off');
  const [chromeTick, setChromeTick] = useState(0);
  const chromeOpacity = useSharedValue(1);
  const [aod, setAod] = useState(false);
  const [locked, setLocked] = useState(false);
  const [party, setParty] = useState(false);
  // Modo fiesta: the artwork thumps with the kick.
  const partyThump = useAnimatedStyle(() => ({ transform: [{ scale: 1 + partyBeat.value * 0.06 }] }));
  const [scrubTo, setScrubTo] = useState<number | null>(null);
  const scrubX = useSharedValue(0);
  const scrubStart = useSharedValue(0);
  const scrubSec = useSharedValue(-1);

  // No Canvas for this song: the cover instead, and back to the Canvas on the next song that has one.
  const canvasState = useCanvasState(track);
  const [canvasFallback, setCanvasFallback] = useState(false);
  // Adjusted while rendering (React's pattern for state that follows other state).
  if (mode === 'canvas' && canvasState === 'none') {
    setMode('cover');
    setCanvasFallback(true);
  } else if (canvasFallback && mode === 'cover' && canvasState === 'ready') {
    setMode('canvas');
    setCanvasFallback(false);
  }

  const immersive = mode !== 'cover';
  const fullBleedStage = mode === 'canvas' || mode === 'video';

  /*
   * Spotify-style page: the controls scroll up and the song's story follows
   * (artist, song, trivia). Scrolling is our own UI-thread pan, so it never
   * fights the pull-down-to-close or the sideways mode swipe. Lyrics and the
   * cassette keep the stage to themselves (they scroll and scrub).
   */
  const scrollable = !landscape && mode !== 'lyrics' && mode !== 'cassette';
  const scrollY = useSharedValue(0);
  const maxScroll = useSharedValue(0);
  const panFrom = useSharedValue(0);
  useEffect(() => {
    if (scrollable) return;
    cancelAnimation(scrollY);
    scrollY.value = 0;
  }, [scrollable, scrollY]);

  // Auto-visualizer fires at most once per opening, never after a manual mode pick.
  const [prev, setPrev] = useState({ playing, id, auto: false });
  if (prev.playing !== playing || prev.id !== id) {
    const trackChanged = prev.id !== id;
    const fire = playing && !prev.playing && !trackChanged && !prev.auto && autoVisualizer && mode === 'cover';
    setPrev({ playing, id, auto: prev.auto || fire });
    if (fire) setMode(lastVisualizer);
    if (trackChanged) setSide('A');
  }

  const touring = useTourActive();
  const chromeShown = !locked && (chrome || !immersive || !playing || touring);
  const showChrome = useCallback(() => {
    setChrome(true);
    setChromeTick((t) => t + 1);
  }, []);
  // One tap reaches both the "show controls" catcher and the stage's tap gesture:
  // only the first toggle of a tap counts, or the controls flicker on and off.
  const flipChrome = useCallback(
    (show: boolean) => {
      const now = Date.now();
      if (now - lastChromeFlip < 400) return;
      lastChromeFlip = now;
      if (show) showChrome();
      else setChrome(false);
    },
    [showChrome],
  );

  useEffect(() => {
    if (!chrome || !immersive || mode === 'canvas' || mode === 'lyrics' || !playing || sheet !== 'none') return;
    const t = setTimeout(() => setChrome(false), HIDE_AFTER);
    return () => clearTimeout(t);
  }, [chrome, immersive, mode, playing, chromeTick, sheet]);

  useEffect(() => {
    chromeOpacity.value = withTiming(chromeShown ? 1 : 0, { duration: 260 });
  }, [chromeShown, chromeOpacity]);
  // Reading below the fold always keeps the controls visible.
  const chromeStyle = useAnimatedStyle(() => ({ opacity: scrollY.value > 4 ? 1 : chromeOpacity.value }));

  const aodAllowed = aodEnabled && mode === 'cassette' && sheet === 'none';
  useEffect(() => {
    if (!aodAllowed || aod) return;
    const t = setTimeout(() => setAod(true), aodDelay * 1000);
    return () => clearTimeout(t);
  }, [aodAllowed, aod, aodDelay, chrome, chromeTick]);
  const aodShown = aod && aodAllowed;

  const wakeFromAod = useCallback(() => {
    setAod(false);
    setChrome(true);
    setChromeTick((t) => t + 1);
    tap('select');
  }, []);

  const navigation = useNavigation();
  const [ready, setReady] = useState(false);
  const active = useAppActive();
  const live = ready && active;
  // The details below the fold mount a beat after the slide-in, so they never cost it a frame.
  const [detailsOn, setDetailsOn] = useState(false);
  useEffect(() => {
    if (!ready || detailsOn) return;
    const t = setTimeout(() => setDetailsOn(true), 700);
    return () => clearTimeout(t);
  }, [ready, detailsOn]);

  useEffect(() => {
    const done = () => setReady(true);
    const unsub = navigation.addListener('transitionEnd' as never, done);
    const fallback = setTimeout(done, 420);
    return () => {
      unsub();
      clearTimeout(fallback);
    };
  }, [navigation]);

  const ambient = useSettings((x) => x.ambientShare);
  const showAmbient = ambient && (mode === 'cover' || mode === 'lyrics');
  const needsAnalyzer = live && (VISUALIZERS.find((v) => v.id === mode)?.needsAnalyzer ?? false);

  useEffect(() => {
    if (!needsAnalyzer) return;
    let alive = true;
    void acquireAnalyzer().then((m) => alive && setAnalyzer(m));
    return () => {
      alive = false;
      releaseAnalyzer();
      setAnalyzer('off');
    };
  }, [needsAnalyzer]);

  useEffect(() => {
    if (needsAnalyzer) rearmAnalyzer();
  }, [loadSeq, needsAnalyzer]);

  useEffect(() => {
    if (!((immersive && keepAwake && playing) || aodShown || locked)) return;
    activateKeepAwakeAsync('quartz-visualizer').catch(() => {});
    return () => void deactivateKeepAwake('quartz-visualizer').catch(() => {});
  }, [immersive, keepAwake, playing, aodShown, locked]);

  const cycleMode = useCallback(
    (dir: 1 | -1) => {
      const i = MODES.findIndex((m) => m.id === mode);
      const next = MODES[(i + dir + MODES.length) % MODES.length].id;
      setMode(next);
      if (next !== 'cover') useSettings.getState().set({ lastVisualizer: next });
      tap('select');
    },
    [mode],
  );

  const flipSide = useCallback(() => {
    setSide((s) => (s === 'A' ? 'B' : 'A'));
    tap('medium');
  }, []);

  const pickMode = useCallback(
    (m: Mode) => {
      setMode(m);
      setCanvasFallback(false);
      setPrev((p) => ({ ...p, auto: true }));
      if (m !== 'cover') useSettings.getState().set({ lastVisualizer: m });
      showChrome();
      tap('select');
    },
    [showChrome],
  );

  const [chromeZone, setChromeZone] = useState({ top: 0, bottom: Infinity });
  const zoneTop = chromeZone.top;
  const zoneBottom = chromeZone.bottom;
  const skipChrome = (e: GestureTouchEvent, m: GestureStateManager) => {
    'worklet';
    const y = e.allTouches[0]?.absoluteY;
    // In the scrolling page the stage zone sits under the controls already.
    if (!immersive || y == null || scrollable) return;
    if (y < zoneTop || y > zoneBottom) m.fail();
  };

  const dragY = useSharedValue(0);
  const dropStyle = useAnimatedStyle(() => ({ transform: [{ translateY: dragY.value }] }));
  const finishClose = () => {
    navigation.setOptions({ animation: 'none' } as never);
    router.back();
  };
  const slideAway = () => {
    'worklet';
    dragY.set(
      withTiming(height, { duration: 220, easing: Easing.out(Easing.cubic) }, (done) => {
        if (done) scheduleOnRN(finishClose);
      }),
    );
  };
  const dismiss = useCallback(() => slideAway(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const onDoubleTap = () => {
    if (mode === 'cassette') flipSide();
  };
  const onSingleTap = () => {
    if (!immersive) return;
    if (mode === 'cassette') {
      Player.toggle();
      tap('medium');
      showChrome();
      return;
    }
    flipChrome(!chromeShown);
  };
  const finishScrub = (to: number) => {
    setScrubTo(null);
    Player.seek(to);
    tap('select');
  };

  const cassetteMode = mode === 'cassette';
  const stageWidth = Math.max(1, immersiveStage.w || coverStage.w || width);

  const swipe = Gesture.Pan()
    .onTouchesDown(skipChrome)
    .activeOffsetX(cassetteMode ? [-8, 8] : [-30, 30])
    .failOffsetY([-25, 25])
    .onStart(() => {
      'worklet';
      if (!cassetteMode) return;
      scrubStart.set(playbackTime());
      scrubSec.set(-1);
    })
    .onUpdate((e) => {
      'worklet';
      if (!cassetteMode) return;
      scrubX.set(e.translationX);
      const d = transport.value.duration;
      const to = Math.max(0, Math.min(d, scrubStart.value + (e.translationX / stageWidth) * d * 0.4));
      const sec = Math.floor(to);
      if (sec !== scrubSec.value) {
        scrubSec.set(sec);
        scheduleOnRN(setScrubTo, to);
      }
    })
    .onEnd((e) => {
      'worklet';
      if (cassetteMode) {
        const d = transport.value.duration;
        const to = Math.max(0, Math.min(d, scrubStart.value + (e.translationX / stageWidth) * d * 0.4));
        scrubX.set(withSpring(0, { damping: 16, stiffness: 180 }));
        scheduleOnRN(finishScrub, to);
        return;
      }
      if (Math.abs(e.translationX) > 60) scheduleOnRN(cycleMode, e.translationX < 0 ? 1 : -1);
    });

  const drop = Gesture.Pan()
    .onTouchesDown(skipChrome)
    .activeOffsetY(24)
    .failOffsetX([-25, 25])
    .onUpdate((e) => {
      'worklet';
      dragY.set(Math.max(0, e.translationY));
    })
    .onEnd((e) => {
      'worklet';
      if (e.translationY > 120 || e.velocityY > 900) slideAway();
      else dragY.set(withSpring(0, { damping: 22, stiffness: 260 }));
    });

  const doubleTap = Gesture.Tap()
    .onTouchesDown(skipChrome)
    .numberOfTaps(2)
    .onEnd(() => {
      'worklet';
      scheduleOnRN(onDoubleTap);
    });
  const singleTap = Gesture.Tap()
    .onTouchesDown(skipChrome)
    .onEnd(() => {
      'worklet';
      scheduleOnRN(onSingleTap);
    });

  // Pocket mode: the stage's own gestures (swipe to skip, drag to close, scrub the tape)
  // sit under the lock too, and the overlay alone does not stop native gestures.
  const stageGesture = locked
    ? Gesture.Manual()
    : mode === 'lyrics'
      ? swipe
      : Gesture.Race(swipe, drop, Gesture.Exclusive(doubleTap, singleTap));

  // Scrolling page: taps and the sideways swipe on the stage, the vertical pan on the whole screen.
  const heroGesture = Gesture.Race(swipe, Gesture.Exclusive(doubleTap, singleTap));
  const pageScroll = Gesture.Pan()
    .activeOffsetY([-12, 12])
    .failOffsetX([-18, 18])
    .onStart(() => {
      'worklet';
      cancelAnimation(scrollY);
      panFrom.set(scrollY.value);
    })
    .onUpdate((e) => {
      'worklet';
      const next = panFrom.value - e.translationY;
      // Pulling down from the top drags the player away, like before.
      if (panFrom.value <= 1 && next < 0) {
        scrollY.set(0);
        dragY.set(-next);
        return;
      }
      const max = maxScroll.value;
      scrollY.set(next > max ? max + (next - max) * 0.25 : next < 0 ? next * 0.25 : next);
    })
    .onEnd((e) => {
      'worklet';
      if (dragY.value > 0) {
        if (dragY.value > 120 || e.velocityY > 900) slideAway();
        else dragY.set(withSpring(0, { damping: 22, stiffness: 260 }));
        return;
      }
      const max = maxScroll.value;
      if (scrollY.value < 0) scrollY.set(withSpring(0, { damping: 24, stiffness: 220 }));
      else if (scrollY.value > max) scrollY.set(withSpring(max, { damping: 24, stiffness: 220 }));
      else scrollY.set(withDecay({ velocity: -e.velocityY, clamp: [0, max], deceleration: 0.997 }));
    });

  // Cinematic depth while scrolling: the stage drifts slower than the page and fades to black.
  const stageDepth = useAnimatedStyle(() => ({
    transform: [
      { translateY: -Math.max(0, scrollY.value) * 0.35 },
      { scale: 1 + interpolate(scrollY.value, [0, height], [0, 0.06], Extrapolation.CLAMP) },
    ],
  }));
  const stageDim = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [0, height * 0.75], [0, 0.88], Extrapolation.CLAMP),
  }));
  const pageMove = useAnimatedStyle(() => ({ transform: [{ translateY: -scrollY.value }] }));
  // Past the controls the top bar turns solid and names the song.
  const headerSolid = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [height * 0.45, height * 0.7], [0, 1], Extrapolation.CLAMP),
  }));
  /** From "Más": glide down to the details (switching off lyrics/cassette, which have none). */
  const openDetails = () => {
    setSheet('none');
    if (!scrollable && !landscape) setMode('canvas');
    const target = Math.max(0, height - insets.top - 76);
    setTimeout(() => {
      scrollY.value = withTiming(Math.min(target, maxScroll.value || target), {
        duration: 620,
        easing: Easing.out(Easing.cubic),
      });
    }, 120);
  };
  const headerCenter = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [height * 0.45, height * 0.7], [1, 0], Extrapolation.CLAMP),
  }));

  const onCoverLayout = useCallback((e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    setCoverStage((s) => (s.w === w && s.h === h ? s : { w, h }));
  }, []);

  const onImmersiveLayout = useCallback((e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    setImmersiveStage((s) => (s.w === w && s.h === h ? s : { w, h }));
  }, []);

  if (!track) {
    return (
      <View style={[styles.screen, { alignItems: 'center', justifyContent: 'center', gap: 16 }]}>
        <Icon name="cassette" size={64} color={colors.accent} />
        <Txt variant="heading">Nada en reproducción</Txt>
        <IconButton icon="chevron-down" label="Cerrar" onPress={() => router.back()} />
      </View>
    );
  }

  if (immersive && aodShown && live) {
    return <CassetteAOD track={track} side={side} onWake={wakeFromAod} />;
  }

  const leavePlayerAndGo = (fn: () => void) => {
    setSheet('none');
    setTimeout(() => {
      router.back();
      fn();
    }, 60);
  };
  const artistKey = track.albumArtist ?? track.artist;
  const openDedicateForTrack = () => {
    setSheet('none');
    useUI.getState().openDedicate(track.id);
  };

  const tier = tierOf(track.format);

  // Top Header: symmetric 88px left & right zones keep the center album + audio route perfectly centered.
  const topBar = (
    <View
      style={[
        styles.topBar,
        {
          paddingTop: insets.top + 4,
          paddingLeft: insets.left + 8,
          paddingRight: insets.right + 8,
        },
      ]}
    >
      <View style={styles.topSide}>
        <TourTarget id="player.close">
          <IconButton icon="chevron-down" size={28} label="Cerrar reproductor" onPress={dismiss} />
        </TourTarget>
      </View>

      <Animated.View style={[styles.topCenter, headerCenter]}>
        <Pressable
          onPress={() =>
            jamCode ? router.push('/jam') : leavePlayerAndGo(() => openUnifiedAlbum(track.album, artistKey))
          }
          style={styles.albumTrigger}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Reproduciendo desde ${track.album}`}
        >
          {jamCode ? (
            <View style={[styles.roomPill, { borderColor: withAlpha(colors.accent, 0.55) }]}>
              <View style={styles.roomFaces}>
                {jamFaces.map((m, i) => (
                  <View key={m.id} style={[styles.roomFace, i > 0 && { marginLeft: -6 }]}>
                    <Gem color={m.color} size={18} />
                  </View>
                ))}
              </View>
              <Txt style={styles.roomPillText}>SALA {jamCode}</Txt>
              <Icon name="chevron-right" size={14} color={colors.textDim} />
            </View>
          ) : (
            <Txt variant="caption" numberOfLines={1} style={styles.topContextLabel}>
              {track.album} · {index + 1}/{total}
            </Txt>
          )}
        </Pressable>
        <TourTarget id="player.route">
          <AudioRouteChip onPress={() => setSheet('route')} />
        </TourTarget>
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.compactTitle, { top: insets.top + 4 }, headerSolid]}>
        <Txt numberOfLines={1} style={styles.compactTitleText}>
          {track.title}
        </Txt>
        <Txt numberOfLines={1} style={styles.compactArtist}>
          {track.artist}
        </Txt>
      </Animated.View>

      <View ref={rightRef} collapsable={false} style={[styles.topSide, { justifyContent: 'flex-end' }]}>
        <HelpButton size={20} tour={mode === 'cassette' ? 'cassette' : mode === 'lyrics' ? 'lyrics' : 'player'} />
        <IconButton icon="dots-vertical" size={22} label="Más opciones" onPress={() => setSheet('more')} />
      </View>
    </View>
  );

  // Cassette-only floating quick tools right under the top bar (never expands the bottom deck)
  const cassetteQuickStrip =
    mode === 'cassette' ? (
      <View style={styles.cassetteFloatRow}>
        <TourTarget id="tool.flip">
          <Pressable onPress={flipSide} style={styles.cassetteMiniPill} accessibilityRole="button">
            <Icon name="rotate-3d-variant" size={14} color={colors.accent} />
            <Txt variant="caption" style={styles.cassetteMiniText}>
              Lado {side}
            </Txt>
          </Pressable>
        </TourTarget>
        <TourTarget id="tool.skins">
          <Pressable onPress={() => setSheet('skins')} style={styles.cassetteMiniPill} accessibilityRole="button">
            <Icon name="palette-swatch-outline" size={14} color="rgba(255,255,255,0.84)" />
            <Txt variant="caption" style={styles.cassetteMiniText}>
              Estilo
            </Txt>
          </Pressable>
        </TourTarget>
        <TourTarget id="tool.lock">
          <Pressable
            onPress={() => {
              setLocked(true);
              tap('medium');
            }}
            style={styles.cassetteMiniPill}
            accessibilityRole="button"
          >
            <Icon name="lock-outline" size={14} color="rgba(255,255,255,0.84)" />
            <Txt variant="caption" style={styles.cassetteMiniText}>
              Bolsillo
            </Txt>
          </Pressable>
        </TourTarget>
        {aodEnabled ? (
          <TourTarget id="tool.aod">
            <Pressable
              onPress={() => {
                setAod(true);
                tap('medium');
              }}
              style={styles.cassetteMiniPill}
              accessibilityRole="button"
            >
              <Icon name="power-sleep" size={14} color="rgba(255,255,255,0.84)" />
              <Txt variant="caption" style={styles.cassetteMiniText}>
                AOD
              </Txt>
            </Pressable>
          </TourTarget>
        ) : null}
      </View>
    ) : null;

  // Clean, bounded, symmetrical lower control deck (~256dp total height)
  const controlDeck = (
    <View
      style={[
        styles.deck,
        {
          paddingHorizontal: 20 + Math.max(insets.left, insets.right),
          // The details panel peeks PEEK above the gesture bar: keep a clear gap above it.
          paddingBottom: Math.max(insets.bottom, 8) + (scrollable ? PEEK + 24 : 6),
          maxWidth: landscape ? 520 : 600,
        },
      ]}
    >
      {mode === 'canvas' ? <LiveCanvasLyric track={track} onPress={() => pickMode('lyrics')} /> : null}

      {/* 1. Song Title, Artist, Format Badge & Heart Favorite */}
      <TourTarget id="player.info" style={styles.fullWidth}>
        <View style={styles.titleRow}>
          {immersive ? (
            <Pressable
              onPress={() => pickMode('cover')}
              style={styles.miniThumbWrap}
              accessibilityRole="button"
              accessibilityLabel="Ver carátula grande"
            >
              <Artwork uri={track.artwork} seed={track.album} size={46} radius={8} />
            </Pressable>
          ) : null}

          <View style={styles.titleMeta}>
            <Marquee variant="title" text={track.title} style={styles.cinemaTitle} />
            <View style={styles.artistQualityRow}>
              <Pressable
                onPress={() => {
                  tap('select');
                  leavePlayerAndGo(() => openUnifiedArtist(artistKey));
                }}
                hitSlop={6}
                style={{ flexShrink: 1 }}
                accessibilityRole="button"
                accessibilityLabel={`Ir al artista ${track.artist}`}
              >
                <Txt variant="body" numberOfLines={1} style={styles.artistName}>
                  {track.artist}
                </Txt>
              </Pressable>
              <Pressable
                onPress={() => {
                  tap('select');
                  setSheet('quality');
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Calidad: ${tier.name}`}
              >
                <FormatBadge format={track.format} compact />
              </Pressable>
            </View>
          </View>

          <View style={styles.titleActions}>
            {track.source === 'youtube' ? (
              <PlayerDownloadButton track={track} />
            ) : (
              <IconButton
                icon="check-circle"
                color={colors.accent}
                label="En tu teléfono: tocar para eliminarla"
                size={22}
                onPress={() => (tap('select'), confirmDeleteTrack(track))}
              />
            )}
            <IconButton
              icon={fav ? 'heart' : 'heart-outline'}
              color={fav ? colors.accent : '#FFFFFF'}
              size={25}
              label={fav ? 'Quitar de favoritas' : 'Añadir a favoritas'}
              onPress={() => {
                tap('medium');
                useLibrary.getState().toggleFavorite(track.id);
              }}
            />
          </View>
        </View>
      </TourTarget>

      {/* 2. Progress SeekBar */}
      <TourTarget id="player.seek" style={styles.fullWidth}>
        <SeekBar />
      </TourTarget>

      {/* 3. Primary Transport */}
      <TourTarget id="player.controls" style={styles.fullWidth}>
        <Transport onInteract={showChrome} />
      </TourTarget>

      {/* 4. Visualizer Selector + Sound Effects / Dedicate / Queue Row */}
      <View ref={toolsRef} collapsable={false} style={styles.modesAndToolsRow}>
        <VisualizerStrip
          mode={mode}
          quickModes={quickModes}
          onPickMode={pickMode}
          onOpenAll={() => {
            tap('select');
            setSheet('modes');
          }}
        />
        <QuickToolsCluster
          showVideoBtn={mode === 'canvas' || mode === 'video'}
          onVideo={() => setSheet('video')}
          onStudio={() => setSheet('studio')}
          onQueue={() => router.push('/queue')}
        />
      </View>
    </View>
  );

  // Cover stage sizing (strictly isolated from immersiveStage so switching modes never jumps)
  const fallbackCover = Math.max(120, Math.floor(Math.min(width - 56, height * 0.38, 340)));
  const coverSize =
    coverStage.w > 0 && coverStage.h > 0
      ? Math.max(120, Math.floor(Math.min(coverStage.w - 48, coverStage.h - 24, 420)))
      : fallbackCover;
  const coverRadius = coverShape === 'round' ? coverSize / 2 : coverShape === 'square' ? 6 : radius.lg;

  const immersiveView =
    immersiveStage.w > 0 && immersiveStage.h > 0 ? (
      mode === 'canvas' ? (
        // Mounted from the first frame (its waiting shot fills the stage while the
        // player slides in); the footage itself starts once the slide is over.
        <CanvasView track={track} width={immersiveStage.w} height={immersiveStage.h} active={live} />
      ) : !live ? (
        <View style={styles.center}>
          <Artwork
            uri={track.artwork}
            seed={track.album}
            size={Math.min(immersiveStage.w - 48, 280)}
            radius={radius.lg}
          />
        </View>
      ) : mode === 'video' ? (
        <VideoStage track={track} width={immersiveStage.w} height={immersiveStage.h} onAdd={() => setSheet('video')} />
      ) : mode === 'cassette' ? (
        <CassetteView track={track} width={immersiveStage.w} height={immersiveStage.h} side={side} drag={scrubX} />
      ) : mode === 'lyrics' ? (
        <LyricsView track={track} width={immersiveStage.w} height={immersiveStage.h} />
      ) : mode === 'spectrum' ? (
        <SpectrumView width={immersiveStage.w} height={immersiveStage.h} />
      ) : mode === 'led' ? (
        <LedView width={immersiveStage.w} height={immersiveStage.h} />
      ) : mode === 'mirror' ? (
        <MirrorView width={immersiveStage.w} height={immersiveStage.h} />
      ) : mode === 'radial' ? (
        <RadialView width={immersiveStage.w} height={immersiveStage.h} artwork={track.artwork} />
      ) : mode === 'vu' ? (
        <VUMeterView width={immersiveStage.w} height={immersiveStage.h} />
      ) : (
        <ScopeView width={immersiveStage.w} height={immersiveStage.h} />
      )
    ) : null;

  const simNote =
    needsAnalyzer && analyzer === 'sim' ? (
      <View style={styles.simNote}>
        <Txt variant="mono" style={{ fontSize: 10 }}>
          SEÑAL SIMULADA
        </Txt>
      </View>
    ) : null;

  const sheets = (
    <>
      <StudioSheet
        visible={sheet === 'studio'}
        onClose={() => setSheet('none')}
        onSpeed={() => setSheet('speed')}
        onFx={() => setSheet('fx')}
        onSleep={() => setSheet('sleep')}
        onVideo={() => setSheet('video')}
      />
      <SpeedSheet visible={sheet === 'speed'} onClose={() => setSheet('none')} onEffects={() => setSheet('fx')} />
      <FxSheet visible={sheet === 'fx'} onClose={() => setSheet('none')} />
      <SkinSheet visible={sheet === 'skins'} onClose={() => setSheet('none')} />
      <VideoSheet visible={sheet === 'video'} onClose={() => setSheet('none')} track={track} />
      <SleepSheet visible={sheet === 'sleep'} onClose={() => setSheet('none')} />
      <Sheet visible={sheet === 'modes'} onClose={() => setSheet('none')}>
        <SheetTitle sub="★ fija tus visualizadores favoritos en la barra">Visualizadores</SheetTitle>
        <ScrollView contentContainerStyle={styles.modeGrid}>
          {MODES.map((m) => {
            const pinned = quickModes.includes(m.id);
            const on = mode === m.id;
            return (
              <View
                key={m.id}
                style={[styles.modeCard, on && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
              >
                <Pressable
                  onPress={() => {
                    pickMode(m.id);
                    setSheet('none');
                  }}
                  style={styles.modeCardMain}
                  accessibilityRole="button"
                  accessibilityLabel={m.label}
                >
                  <Icon name={m.icon} size={22} color={on ? colors.accent : colors.text} />
                  <Txt
                    variant="bodyStrong"
                    numberOfLines={1}
                    style={[{ flexShrink: 1 }, on && { color: colors.accent }]}
                  >
                    {m.label}
                  </Txt>
                </Pressable>
                <Pressable
                  hitSlop={8}
                  style={styles.star}
                  onPress={() => {
                    tap('select');
                    const cur = useSettings.getState().quickModes;
                    const next = cur.includes(m.id) ? cur.filter((q) => q !== m.id) : [...cur, m.id];
                    useSettings
                      .getState()
                      .set({ quickModes: MODES.map((x) => x.id).filter((qId) => next.includes(qId)) });
                  }}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: pinned }}
                  accessibilityLabel={
                    pinned ? `Quitar ${m.label} del acceso rápido` : `Fijar ${m.label} en el acceso rápido`
                  }
                >
                  <Icon
                    name={pinned ? 'star' : 'star-outline'}
                    size={22}
                    color={pinned ? colors.accent : colors.textMute}
                  />
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
      </Sheet>
      <Sheet visible={sheet === 'route'} onClose={() => setSheet('none')}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4 }}>
          <AudioRoutePanel
            format={track.format}
            onOpenEngine={() => (setSheet('none'), router.push('/audio-engine'))}
          />
        </ScrollView>
      </Sheet>
      <Sheet visible={sheet === 'quality'} onClose={() => setSheet('none')}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4 }}>
          <QualityPanel format={track.format} />
        </ScrollView>
      </Sheet>
      <Sheet visible={sheet === 'more'} onClose={() => setSheet('none')}>
        <SheetTitle sub={track.artist}>{track.title}</SheetTitle>
        <SheetItem
          icon="party-popper"
          label={party ? 'Salir del modo fiesta' : 'Modo fiesta'}
          detail={party ? undefined : 'Luces que siguen el ritmo'}
          selected={party}
          onPress={() => {
            setSheet('none');
            setParty((p) => !p);
            tap('medium');
          }}
        />
        <SheetItem
          icon="email-heart-outline"
          label="Dedicar esta canción…"
          detail="Postal musical"
          onPress={openDedicateForTrack}
        />
        <SheetItem
          icon="cards-heart-outline"
          label="Ver mis dedicatorias"
          onPress={() => leavePlayerAndGo(() => router.push('/dedications'))}
        />
        {track.source === 'youtube'
          ? (() => {
              const videoId = track.uri.replace(/^yt:/, '');
              const inLib = !!ytInLibrary(videoId);
              const isDone = inLib || useYtDownloads.getState().items[videoId]?.status === 'done';
              const isBusy =
                !inLib &&
                (useYtDownloads.getState().items[videoId]?.status === 'downloading' ||
                  useYtDownloads.getState().items[videoId]?.status === 'resolving' ||
                  useYtDownloads.getState().items[videoId]?.status === 'queued');
              return (
                <SheetItem
                  icon={isDone ? 'check-circle' : isBusy ? 'progress-download' : 'download'}
                  label={
                    isDone
                      ? 'Guardada en la biblioteca local'
                      : isBusy
                        ? 'Guardando en la biblioteca…'
                        : 'Guardar en biblioteca local'
                  }
                  onPress={() => {
                    setSheet('none');
                    if (isDone) {
                      useUI.getState().showToast('Ya está guardada en tu biblioteca local');
                    } else if (!isBusy) {
                      downloadYt([
                        {
                          videoId,
                          title: track.title,
                          artist: track.artist,
                          album: track.album,
                          thumbnail: track.artwork,
                          duration: track.duration,
                        },
                      ]);
                      useUI.getState().showToast('Guardando en tu biblioteca local…');
                    }
                  }}
                />
              );
            })()
          : null}
        <SheetItem
          icon="book-open-page-variant-outline"
          label="Sobre el artista, canción y datos curiosos"
          onPress={openDetails}
        />
        <SheetItem
          icon="information-outline"
          label="Información técnica"
          onPress={() => (setSheet('none'), router.push({ pathname: '/info', params: { id: track.id } }))}
        />
        <SheetItem
          icon="playlist-plus"
          label="Añadir a una lista…"
          onPress={() => (setSheet('none'), useUI.getState().pickPlaylist([track.id]))}
        />
        <SheetItem
          icon="account-music"
          label="Ir al artista"
          detail={artistKey}
          onPress={() => leavePlayerAndGo(() => openUnifiedArtist(artistKey))}
        />
        <SheetItem
          icon="album"
          label="Ir al álbum"
          detail={track.album}
          onPress={() => leavePlayerAndGo(() => openUnifiedAlbum(track.album, artistKey))}
        />
        <SheetItem
          icon="movie-plus-outline"
          label="Elegir GIF o vídeo corto (Canvas)…"
          onPress={() => setSheet('video')}
        />
        <SheetItem
          icon="image-edit-outline"
          label="Cambiar portada…"
          onPress={() => {
            setSheet('none');
            setTimeout(() => useUI.getState().openCover(track.id), 300);
          }}
        />
        <SheetItem
          icon="tune-vertical"
          label="Ecualizador"
          onPress={() => (setSheet('none'), router.push('/equalizer'))}
        />
        <SheetItem
          icon="cog-outline"
          label="Ajustes del visualizador"
          onPress={() => (setSheet('none'), router.push('/settings'))}
        />
      </Sheet>
    </>
  );

  const chromeCatcher = chromeShown ? null : (
    <Pressable
      style={StyleSheet.absoluteFill}
      onPress={() => flipChrome(true)}
      accessibilityLabel="Mostrar controles"
    />
  );

  const backdrop =
    ambient && active ? (
      <AmbientLayer uri={track.artwork} visible={showAmbient} still={!ready || !showAmbient} />
    ) : null;

  /* ── Scrolling page (portrait, every mode but lyrics and cassette) ── */
  if (scrollable) {
    const details = detailsOn ? (
      <PlayerDetails
        track={track}
        bottomInset={insets.bottom}
        onOpenArtist={() => leavePlayerAndGo(() => openUnifiedArtist(artistKey))}
        onOpenAlbum={() => leavePlayerAndGo(() => openUnifiedAlbum(track.album, artistKey))}
        onDedicate={openDedicateForTrack}
        onOpenDedicationsVault={() => leavePlayerAndGo(() => router.push('/dedications'))}
      />
    ) : null;

    return (
      <GestureDetector gesture={pageScroll}>
        <Animated.View style={[styles.screen, dropStyle]}>
          {glassOn ? <GlassBackdrop /> : null}
          {backdrop}

          {immersive ? (
            <Animated.View style={[StyleSheet.absoluteFill, stageDepth]}>
              <View
                style={[
                  StyleSheet.absoluteFill,
                  !fullBleedStage && {
                    paddingTop: insets.top + 58,
                    paddingBottom: deckH ? deckH - 12 : insets.bottom + 268 + PEEK,
                    paddingLeft: insets.left,
                    paddingRight: insets.right,
                  },
                ]}
              >
                <View ref={stageRef} style={{ flex: 1 }} onLayout={onImmersiveLayout} collapsable={false}>
                  {immersiveView}
                </View>
              </View>
            </Animated.View>
          ) : null}
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim, stageDim]} />

          {simNote}
          <MixingChip />

          <Animated.View style={[styles.page, pageMove]}>
            <View style={{ height }}>
              {immersive ? (
                <GestureDetector gesture={heroGesture}>
                  <View style={StyleSheet.absoluteFill} collapsable={false} />
                </GestureDetector>
              ) : (
                <View
                  style={[
                    styles.coverBody,
                    { paddingTop: insets.top + 60, paddingBottom: deckH ? deckH - 20 : insets.bottom + 286 + PEEK },
                  ]}
                >
                  <GestureDetector gesture={heroGesture}>
                    <View ref={stageRef} style={styles.coverStageBox} onLayout={onCoverLayout} collapsable={false}>
                      {coverStage.w > 0 && coverStage.h > 0 ? (
                        <Animated.View
                          key={track.id}
                          entering={COVER_IN}
                          style={[styles.coverShadow, { borderRadius: coverRadius }, party && partyThump]}
                        >
                          <MotionCover track={track} size={coverSize} radius={coverRadius} active={live} />
                        </Animated.View>
                      ) : null}
                    </View>
                  </GestureDetector>
                </View>
              )}

              <Animated.View
                style={[styles.floatBottom, chromeStyle]}
                pointerEvents="box-none"
                onLayout={(e) => {
                  const h = Math.round(e.nativeEvent.layout.height);
                  setDeckH((d) => (Math.abs(d - h) < 2 ? d : h));
                }}
              >
                <LinearGradient
                  pointerEvents="none"
                  colors={
                    immersive
                      ? ['rgba(11,11,12,0)', 'rgba(11,11,12,0.78)', 'rgba(11,11,12,0.96)']
                      : ['rgba(11,11,12,0)', 'rgba(11,11,12,0)']
                  }
                  locations={[0, 0.34, 1]}
                  style={StyleSheet.absoluteFill}
                />
                <View style={{ paddingTop: 36, width: '100%' }}>{controlDeck}</View>
                {chromeCatcher}
              </Animated.View>
            </View>

            <View
              // It peeks above the system gesture bar, not under it (the bar's pill drew across its heading).
              style={{ marginTop: -(PEEK + Math.max(insets.bottom, 8)), zIndex: 5 }}
              onLayout={(e) => {
                maxScroll.value = Math.max(0, e.nativeEvent.layout.height - PEEK - Math.max(insets.bottom, 8));
              }}
            >
              {details}
            </View>
          </Animated.View>

          <Animated.View style={[styles.floatTop, chromeStyle]} pointerEvents="box-none">
            <LinearGradient
              pointerEvents="none"
              colors={['rgba(11,11,12,0.82)', 'rgba(11,11,12,0)']}
              style={StyleSheet.absoluteFill}
            />
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim, headerSolid]} />
            {topBar}
            {chromeCatcher}
          </Animated.View>

          {party ? <PartyMode /> : null}
          {sheets}
          {locked ? <LockOverlay onUnlock={() => setLocked(false)} /> : null}
        </Animated.View>
      </GestureDetector>
    );
  }

  /* ── Immersive layout without the scrolling page: Lyrics, Cassette, landscape ── */
  if (immersive) {
    return (
      <Animated.View style={[styles.screen, dropStyle]}>
        {glassOn ? <GlassBackdrop /> : null}
        {backdrop}

        <GestureDetector gesture={stageGesture}>
          <View
            style={[
              StyleSheet.absoluteFill,
              !fullBleedStage &&
                (cassetteMode && !landscape
                  ? // The cassette fills the screen; the controls float over it and fade
                    // away while it plays (tap to bring them back).
                    {
                      paddingTop: insets.top + 8,
                      paddingBottom: insets.bottom + 8,
                      paddingLeft: insets.left,
                      paddingRight: insets.right,
                    }
                  : {
                      paddingTop: insets.top + (cassetteMode ? 90 : 58),
                      paddingBottom: landscape
                        ? insets.bottom + 16
                        : Number.isFinite(zoneBottom)
                          ? Math.max(insets.bottom + 200, height - zoneBottom - 16)
                          : insets.bottom + 268,
                      paddingLeft: insets.left,
                      paddingRight: insets.right,
                    }),
            ]}
          >
            <View ref={stageRef} style={{ flex: 1 }} onLayout={onImmersiveLayout} collapsable={false}>
              {immersiveView}
            </View>
          </View>
        </GestureDetector>

        {simNote}
        <MixingChip />

        {scrubTo != null && cassetteMode ? (
          <View style={styles.scrub} pointerEvents="none">
            <Icon
              name={scrubTo >= usePlayer.getState().position ? 'fast-forward' : 'rewind'}
              size={18}
              color={colors.text}
            />
            <Txt variant="title" style={{ fontSize: 20 }}>
              {formatTime(scrubTo)}
            </Txt>
          </View>
        ) : null}

        <Animated.View
          style={[styles.floatTop, chromeStyle]}
          pointerEvents="box-none"
          onLayout={(e) => {
            const top = e.nativeEvent.layout.height;
            setChromeZone((z) => (z.top === top ? z : { ...z, top }));
          }}
        >
          <LinearGradient colors={['rgba(10,10,14,0.88)', 'rgba(10,10,14,0)']} style={StyleSheet.absoluteFill} />
          {topBar}
          {cassetteQuickStrip}
          {chromeCatcher}
        </Animated.View>

        <Animated.View
          style={[styles.floatBottom, chromeStyle]}
          pointerEvents="box-none"
          onLayout={(e) => {
            const bottom = e.nativeEvent.layout.y;
            setChromeZone((z) => (z.bottom === bottom ? z : { ...z, bottom }));
          }}
        >
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(10,10,14,0)', 'rgba(10,10,14,0.92)', colors.base]}
            locations={[0, 0.28, 1]}
            style={StyleSheet.absoluteFill}
          />
          <View style={{ paddingTop: 28, width: '100%' }}>{controlDeck}</View>
          {chromeCatcher}
        </Animated.View>

        {party ? <PartyMode /> : null}
        {sheets}
        {locked ? <LockOverlay onUnlock={() => setLocked(false)} /> : null}
      </Animated.View>
    );
  }

  /* ── Carátula (Cover) layout: crisp 1:1 square artwork + clean control deck ── */
  return (
    <Animated.View style={[styles.screen, dropStyle]}>
      {glassOn ? <GlassBackdrop /> : null}
      {backdrop}
      {topBar}
      <View style={[styles.coverBody, landscape && { flexDirection: 'row', alignItems: 'center' }]}>
        <GestureDetector gesture={stageGesture}>
          <View
            ref={stageRef}
            style={[styles.coverStageBox, landscape && { height: '100%' }]}
            onLayout={onCoverLayout}
            collapsable={false}
          >
            {coverStage.w > 0 && coverStage.h > 0 ? (
              <Animated.View
                key={track.id}
                entering={COVER_IN}
                style={[styles.coverShadow, { borderRadius: coverRadius }, party && partyThump]}
              >
                <MotionCover track={track} size={coverSize} radius={coverRadius} active={live} />
              </Animated.View>
            ) : null}
          </View>
        </GestureDetector>
        <View style={landscape ? { flex: 1, justifyContent: 'center' } : styles.fullWidth}>{controlDeck}</View>
      </View>
      {party ? <PartyMode /> : null}
      {sheets}
    </Animated.View>
  );
}

/** Compact, single-line visualizer selector strip (`flexGrow: 0` so height is strictly bounded). */
const VisualizerStrip = memo(function VisualizerStrip({
  mode,
  quickModes,
  onPickMode,
  onOpenAll,
}: {
  mode: Mode;
  quickModes: Mode[];
  onPickMode: (m: Mode) => void;
  onOpenAll: () => void;
}) {
  const quick = MODES.filter((m) => quickModes.includes(m.id) || m.id === mode);
  return (
    <TourTarget id="player.modes" style={{ flex: 1, minWidth: 0 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.modesScroll}
        contentContainerStyle={styles.modesContent}
        accessibilityRole="tablist"
      >
        {quick.map((m) => {
          const on = mode === m.id;
          return (
            <Pressable
              key={m.id}
              onPress={() => onPickMode(m.id)}
              style={[styles.modeChip, on && { backgroundColor: colors.accent }]}
              hitSlop={3}
              accessibilityRole="tab"
              accessibilityLabel={m.label}
              accessibilityState={{ selected: on }}
            >
              <Icon name={m.icon} size={18} color={on ? colors.onAccent : 'rgba(255,255,255,0.66)'} />
            </Pressable>
          );
        })}
        <View style={styles.trayRule} />
        <Pressable
          onPress={onOpenAll}
          style={styles.modeChip}
          hitSlop={3}
          accessibilityRole="button"
          accessibilityLabel="Todos los visualizadores"
        >
          <Icon name="dots-horizontal" size={20} color="rgba(255,255,255,0.66)" />
        </Pressable>
      </ScrollView>
    </TourTarget>
  );
});

/** Right-side aligned cluster of quick action buttons: GIF (when applicable), Sound Effects, Dedicate, Queue. */
const QuickToolsCluster = memo(function QuickToolsCluster({
  showVideoBtn,
  onVideo,
  onStudio,
  onQueue,
}: {
  showVideoBtn: boolean;
  onVideo: () => void;
  onStudio: () => void;
  onQueue: () => void;
}) {
  const rate = usePlayer((s) => s.rate);
  const fxOn = usePlayer((s) => s.fx.length > 0 || s.nightcore || s.slowed);
  const eqOn = useEq((s) => s.enabled);
  const sleepOn = usePlayer((s) => !!s.sleepAt || s.sleepEndOfTrack);
  const abOn = usePlayer((s) => s.abA != null);
  const studioActive = fxOn || eqOn || sleepOn || abOn || rate !== 1;

  return (
    <View style={styles.toolsCluster}>
      {/* Sound tools stand apart from the visual modes. */}
      <View style={styles.toolsRule} />
      {showVideoBtn ? (
        <TourTarget id="tool.video">
          <Pressable
            onPress={() => {
              tap('select');
              onVideo();
            }}
            style={styles.toolCircle}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Personalizar GIF o vídeo"
          >
            <Icon name="movie-edit-outline" size={21} color="rgba(255,255,255,0.84)" />
          </Pressable>
        </TourTarget>
      ) : null}

      <TourTarget id="tool.fx">
        <Pressable
          onPress={() => {
            tap('select');
            onStudio();
          }}
          style={[styles.toolCircle, studioActive && { backgroundColor: colors.accentSoft }]}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={studioActive ? 'Efectos de sonido (activos)' : 'Efectos de sonido'}
        >
          <Icon
            name="tune-vertical-variant"
            size={21}
            color={studioActive ? colors.accent : 'rgba(255,255,255,0.86)'}
          />
          {studioActive ? <View style={[styles.studioDot, { backgroundColor: colors.accent }]} /> : null}
        </Pressable>
      </TourTarget>

      <Pressable
        onPress={() => {
          tap('select');
          onQueue();
        }}
        style={styles.toolCircle}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="Cola de reproducción"
      >
        <Icon name="playlist-music-outline" size={22} color="rgba(255,255,255,0.88)" />
      </Pressable>
    </View>
  );
});

const Transport = memo(function Transport({ onInteract }: { onInteract: () => void }) {
  const playing = usePlayer((s) => s.playing);
  const shuffle = usePlayer((s) => s.shuffle);
  const repeat = usePlayer((s) => s.repeat);
  const act = (fn: () => void) => () => {
    fn();
    onInteract();
  };
  return (
    <View style={styles.transport}>
      <IconButton
        icon="shuffle-variant"
        size={22}
        active={shuffle}
        color={shuffle ? colors.accent : 'rgba(255,255,255,0.72)'}
        label="Aleatorio"
        onPress={act(Player.toggleShuffle)}
      />
      <IconButton
        icon="skip-previous"
        size={34}
        color="#FFFFFF"
        label="Anterior"
        onPress={act(Player.prev)}
        onLongPress={act(() => Player.seekBy(-15))}
      />
      <Pressable
        onPress={act(Player.toggle)}
        style={({ pressed }) => [styles.playCircle, pressed && { transform: [{ scale: 0.94 }] }]}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Pausar' : 'Reproducir'}
      >
        <View style={!playing ? { marginLeft: 3 } : undefined}>
          <Icon name={playing ? 'pause' : 'play'} size={30} color="#0A0A0F" />
        </View>
      </Pressable>
      <IconButton
        icon="skip-next"
        size={34}
        color="#FFFFFF"
        label="Siguiente"
        onPress={act(Player.next)}
        onLongPress={act(() => Player.seekBy(15))}
      />
      <IconButton
        icon={repeat === 'one' ? 'repeat-once' : 'repeat'}
        size={22}
        active={repeat !== 'off'}
        color={repeat !== 'off' ? colors.accent : 'rgba(255,255,255,0.72)'}
        label={`Repetir: ${repeat === 'one' ? 'una' : repeat === 'all' ? 'todas' : 'no'}`}
        onPress={act(Player.cycleRepeat)}
      />
    </View>
  );
});

/** Pocket / lock mode: swallows every touch; a long press on the pill unlocks. */
function LockOverlay({ onUnlock }: { onUnlock: () => void }) {
  const insets = useSafeAreaInsets();
  const hold = useSharedValue(0);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);
  const fill = useAnimatedStyle(() => ({ transform: [{ scale: hold.value }], opacity: 0.4 + hold.value * 0.6 }));
  // A native gesture: the stage underneath is handled natively too, so a plain
  // Pressable here would never see the press.
  const unlock = Gesture.LongPress()
    .minDuration(700)
    .maxDistance(40)
    .hitSlop(12)
    .onBegin(() => {
      hold.set(withTiming(1, { duration: 700 }));
    })
    .onStart(() => {
      scheduleOnRN(tap, 'medium');
      scheduleOnRN(onUnlock);
    })
    .onFinalize(() => {
      hold.set(withTiming(0, { duration: 150 }));
    });
  return (
    <View style={StyleSheet.absoluteFill} onStartShouldSetResponder={() => true}>
      <View style={[styles.lockWrap, { bottom: insets.bottom + 28 }]}>
        <GestureDetector gesture={unlock}>
          <View
            style={styles.lockBtn}
            accessible
            accessibilityRole="button"
            accessibilityLabel="Mantén pulsado para desbloquear"
            onAccessibilityTap={onUnlock}
          >
            <Animated.View style={[styles.lockFill, { backgroundColor: colors.accentSoft }, fill]} />
            <Icon name="lock" size={24} color={colors.accent} />
          </View>
        </GestureDetector>
        <Txt variant="caption" style={styles.lockHint}>
          Modo bolsillo · mantén pulsado para desbloquear
        </Txt>
      </View>
    </View>
  );
}

function SkinSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const list = useSkinList();
  const mode = useSettings((s) => s.cassetteSkinMode);
  const current = useSettings((s) => s.cassetteSkin);
  const mine = mode === 'fixed' ? list.find((sk) => sk.id === current && !isBuiltinSkin(sk.id)) : undefined;
  const pickSkin = (patch: Partial<{ cassetteSkinMode: 'auto' | 'fixed'; cassetteSkin: CassetteSkinId }>) => {
    tap('select');
    useSettings.getState().set(patch);
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle sub="Se aplica al momento">Estilo del cassette</SheetTitle>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.skinStrip}>
        <Pressable
          onPress={() => pickSkin({ cassetteSkinMode: 'auto' })}
          style={[styles.skinCard, mode === 'auto' && { borderColor: colors.accent }]}
          accessibilityRole="radio"
          accessibilityState={{ checked: mode === 'auto' }}
        >
          <View style={[styles.skinThumb, styles.center, { backgroundColor: colors.surface3 }]}>
            <Icon name="auto-fix" size={26} color={colors.accent} />
          </View>
          <Txt variant="caption" numberOfLines={1}>
            Automático
          </Txt>
        </Pressable>
        {list.map((sk) => {
          const on = mode === 'fixed' && current === sk.id;
          return (
            <Pressable
              key={sk.id}
              onPress={() => pickSkin({ cassetteSkinMode: 'fixed', cassetteSkin: sk.id })}
              onLongPress={() => {
                if (!sk.id.startsWith('custom_')) return;
                onClose();
                router.push({ pathname: '/cassette-maker', params: { id: sk.id } });
              }}
              style={[styles.skinCard, on && { borderColor: colors.accent }]}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={sk.name}
            >
              <LinearGradient
                colors={[sk.shellLight, sk.shell]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.skinThumb}
              >
                <View style={[styles.skinPaper, { backgroundColor: sk.paper }]}>
                  <LinearGradient
                    colors={sk.stripe}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.skinStripe}
                  />
                </View>
              </LinearGradient>
              <Txt variant="caption" numberOfLines={1} style={on && { color: colors.accent }}>
                {sk.name.split(' · ')[0]}
              </Txt>
            </Pressable>
          );
        })}
      </ScrollView>
      {mine ? (
        <SheetItem
          icon="pencil-outline"
          label={`Editar “${mine.name}”`}
          detail="Cambia el que estás usando"
          onPress={() => {
            onClose();
            router.push({ pathname: '/cassette-maker', params: { id: mine.id } });
          }}
        />
      ) : null}
      <SheetItem
        icon="palette-outline"
        label="Crea tu cassette"
        detail="Uno nuevo: colores, degradados y stickers"
        onPress={() => {
          onClose();
          router.push('/cassette-maker');
        }}
      />
    </Sheet>
  );
}

function AmbientLayer({ uri, visible, still }: { uri?: string; visible: boolean; still: boolean }) {
  const opacity = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    opacity.set(withTiming(visible ? 1 : 0, { duration: 320 }));
  }, [visible, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} pointerEvents="none">
      <AmbientBackdrop uri={uri} still={still} />
    </Animated.View>
  );
}

function StudioSheet({
  visible,
  onClose,
  onSpeed,
  onFx,
  onSleep,
  onVideo,
}: {
  visible: boolean;
  onClose: () => void;
  onSpeed: () => void;
  onFx: () => void;
  onSleep: () => void;
  onVideo: () => void;
}) {
  const rate = usePlayer((s) => s.rate);
  const nightcore = usePlayer((s) => s.nightcore);
  const slowed = usePlayer((s) => s.slowed);
  const fx = usePlayer((s) => s.fx);
  const eqOn = useEq((s) => s.enabled);
  const sleepAt = usePlayer((s) => s.sleepAt);
  const sleepEnd = usePlayer((s) => s.sleepEndOfTrack);
  const abA = usePlayer((s) => s.abA);
  const abB = usePlayer((s) => s.abB);

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle sub="Herramientas de reproducción y sonido">Estudio de sonido</SheetTitle>
      <SheetItem
        icon="auto-fix"
        label="Efectos, Nightcore y Slowed"
        detail={nightcore ? 'Nightcore' : slowed ? 'Slowed' : fx.length ? `${fx.length} activos` : 'Original'}
        selected={nightcore || slowed || fx.length > 0}
        onPress={onFx}
      />
      <SheetItem
        icon="speedometer"
        label="Velocidad de reproducción"
        detail={`${rate}×`}
        selected={rate !== 1 && !nightcore && !slowed}
        onPress={onSpeed}
      />
      <SheetItem
        icon="tune-vertical"
        label="Ecualizador de 10 bandas"
        detail={eqOn ? 'Activo' : 'Plano'}
        selected={eqOn}
        onPress={() => {
          onClose();
          router.push('/equalizer');
        }}
      />
      <SheetItem
        icon="repeat"
        label="Repetición de tramo A-B"
        detail={abA == null ? 'Desactivado' : abB == null ? 'Marca B pendiente' : 'Activo (A↔B)'}
        selected={abA != null}
        onPress={() => {
          tap('select');
          Player.markAB();
        }}
      />
      <SheetItem
        icon="timer-outline"
        label="Temporizador de apagado"
        detail={sleepEnd ? 'Fin de pista' : sleepAt ? 'Activo' : 'Desactivado'}
        selected={!!sleepAt || sleepEnd}
        onPress={onSleep}
      />
      <SheetItem icon="movie-plus-outline" label="Personalizar vídeo o GIF de Canvas" onPress={onVideo} />
    </Sheet>
  );
}

function SpeedSheet({ visible, onClose, onEffects }: { visible: boolean; onClose: () => void; onEffects: () => void }) {
  const rate = usePlayer((s) => s.rate);
  const nightcore = usePlayer((s) => s.nightcore);
  const slowed = usePlayer((s) => s.slowed);
  const pitched = nightcore || slowed;
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle sub={nightcore ? 'Nightcore activo' : slowed ? 'Slowed activo' : 'Mantiene el tono original'}>
        Velocidad
      </SheetTitle>
      <View style={styles.rates}>
        {RATES.map((r) => {
          const on = !pitched && rate === r;
          return (
            <Pressable
              key={r}
              onPress={() => {
                tap('select');
                Player.setRate(r);
              }}
              style={[styles.rate, on && { backgroundColor: colors.accent }]}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
            >
              <Txt variant="bodyStrong" style={on && { color: colors.onAccent }}>
                {`${r}×`}
              </Txt>
            </Pressable>
          );
        })}
      </View>
      <SheetItem icon="auto-fix" label="Nightcore, Slowed y efectos…" onPress={onEffects} />
    </Sheet>
  );
}

function FxSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const nightcore = usePlayer((s) => s.nightcore);
  const slowed = usePlayer((s) => s.slowed);
  const fx = usePlayer((s) => s.fx);
  const any = nightcore || slowed || fx.length > 0;
  const preset = FX_PRESETS.find(
    (p) =>
      (p.pitch === 'nightcore') === nightcore &&
      (p.pitch === 'slowed') === slowed &&
      p.fx.length === fx.length &&
      p.fx.every((f) => fx.includes(f)),
  );
  const applyPreset = (p: (typeof FX_PRESETS)[number]) => {
    tap('medium');
    if (p.pitch === 'nightcore') Player.setNightcore(true);
    else if (p.pitch === 'slowed') Player.setSlowed(true);
    else Player.setRate(usePlayer.getState().rate);
    usePlayer.setState({ fx: p.fx });
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle sub={preset ? preset.name : any ? 'Mezcla personalizada' : 'Sonido original'}>Efectos</SheetTitle>
      <ScrollView contentContainerStyle={{ paddingBottom: 8 }}>
        <Txt variant="label" style={styles.fxHead}>
          TONO · ELIGE UNO
        </Txt>
        <View style={styles.fxRow}>
          <FxChip
            icon="speedometer"
            label="Nightcore"
            detail={`${NIGHTCORE_RATE}× · más agudo`}
            on={nightcore}
            onPress={() => (tap('select'), Player.setNightcore(!nightcore))}
          />
          <FxChip
            icon="speedometer-slow"
            label="Slowed"
            detail={`${SLOWED_RATE}× · más grave`}
            on={slowed}
            onPress={() => (tap('select'), Player.setSlowed(!slowed))}
          />
        </View>
        <Txt variant="label" style={styles.fxHead}>
          EFECTOS · COMBÍNALOS
        </Txt>
        {fxSupported ? (
          <View style={styles.fxRow}>
            {FX.map((f) => (
              <FxChip
                key={f.id}
                icon={f.icon}
                label={f.name}
                detail={f.detail}
                on={fx.includes(f.id)}
                onPress={() => (tap('select'), toggleFx(f.id))}
              />
            ))}
          </View>
        ) : (
          <Txt variant="caption" style={{ paddingHorizontal: 20 }}>
            Los efectos necesitan Android con el motor de audio de Quartz.
          </Txt>
        )}
        {fx.includes('lofi') || fx.includes('radio') ? (
          <Txt variant="caption" style={{ paddingHorizontal: 20, paddingTop: 6 }}>
            Lo-fi y Radio son filtros distintos: al activar uno se apaga el otro.
          </Txt>
        ) : null}
        <Txt variant="label" style={styles.fxHead}>
          COMBINACIONES
        </Txt>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presets}>
          {FX_PRESETS.filter((p) => fxSupported || p.fx.length === 0).map((p) => {
            const on = preset?.id === p.id;
            return (
              <Pressable
                key={p.id}
                onPress={() => applyPreset(p)}
                style={[styles.preset, on && { backgroundColor: colors.accent }]}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <Txt variant="bodyStrong" style={on && { color: colors.onAccent }}>
                  {p.name}
                </Txt>
              </Pressable>
            );
          })}
        </ScrollView>
        {any ? (
          <SheetItem
            icon="restore"
            label="Volver al sonido original"
            onPress={() => {
              tap('medium');
              clearFx();
              if (nightcore) Player.setNightcore(false);
              if (slowed) Player.setSlowed(false);
            }}
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function FxChip({
  icon,
  label,
  detail,
  on,
  onPress,
}: {
  icon: IconName;
  label: string;
  detail: string;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.fxChip, on && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={`${label}. ${detail}`}
    >
      <View style={[styles.fxBadge, on && { backgroundColor: colors.accent }]}>
        <Icon name={icon} size={19} color={on ? colors.onAccent : colors.text} />
      </View>
      <View style={{ flex: 1, gap: 1 }}>
        <Txt variant="bodyStrong" numberOfLines={1} style={on && { color: colors.accent }}>
          {label}
        </Txt>
        <Txt variant="caption" numberOfLines={2} style={{ fontSize: 11, lineHeight: 14 }}>
          {detail}
        </Txt>
      </View>
    </Pressable>
  );
}

function VideoSheet({ visible, onClose, track }: { visible: boolean; onClose: () => void; track: Track }) {
  const own = useMedia((s) => s.trackVideos[track.id]);
  const global = useMedia((s) => s.globalVideo);
  const choose = (forAll: boolean) => {
    onClose();
    pick(forAll ? { kind: 'globalVideo' } : { kind: 'trackVideo', id: track.id, title: track.title });
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle sub="Un vídeo o un GIF. Si el vídeo dura lo mismo que la canción, se sincroniza con ella">
        Fondo del visualizador
      </SheetTitle>
      <CanvasLookPicker />
      {!own && !global ? <CanvasMomentPicker track={track} /> : null}
      <SheetItem
        icon="movie-plus-outline"
        label={own ? 'Cambiar el fondo de esta canción' : 'Vídeo o GIF para esta canción'}
        onPress={() => choose(false)}
      />
      <SheetItem
        icon="movie-open-cog-outline"
        label={global ? 'Cambiar el fondo para todas' : 'Vídeo o GIF para todas'}
        detail={global ? 'Activo' : undefined}
        onPress={() => choose(true)}
      />
      {own ? (
        <SheetItem
          icon="movie-remove-outline"
          label="Quitar el fondo de esta canción"
          danger
          onPress={() => {
            forgetUserFile(own);
            useMedia.getState().setTrackVideo(track.id, null);
            onClose();
          }}
        />
      ) : null}
      {global ? (
        <SheetItem
          icon="movie-remove-outline"
          label="Quitar el fondo para todas"
          danger
          onPress={() => {
            forgetUserFile(global);
            useMedia.getState().setGlobalVideo(null);
            onClose();
          }}
        />
      ) : null}
    </Sheet>
  );
}

function SleepSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const sleepAt = usePlayer((s) => s.sleepAt);
  const endOfTrack = usePlayer((s) => s.sleepEndOfTrack);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!visible || !sleepAt) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [visible, sleepAt]);
  const left = sleepAt && now ? Math.max(0, Math.round((sleepAt - now) / 60000)) : 0;
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle
        sub={sleepAt ? `Se detendrá en ${left} min` : endOfTrack ? 'Se detendrá al terminar la pista' : 'Desactivado'}
      >
        Temporizador de apagado
      </SheetTitle>
      {SLEEP.map((m) => (
        <SheetItem
          key={m}
          icon="timer-outline"
          label={`${m} minutos`}
          onPress={() => (Player.setSleepTimer(m), onClose())}
        />
      ))}
      <SheetItem
        icon="timer-sand"
        label="Al terminar la pista"
        selected={endOfTrack}
        onPress={() => (Player.setSleepEndOfTrack(true), onClose())}
      />
      {sleepAt || endOfTrack ? (
        <SheetItem icon="close" label="Desactivar" danger onPress={() => (Player.setSleepTimer(null), onClose())} />
      ) : null}
    </Sheet>
  );
}

const COVER_IN = FadeIn.duration(480).easing(Easing.out(Easing.cubic));

const MixingChip = memo(function MixingChip() {
  const phase = useStems((s) => s.lastPhase);
  const mixing = phase === SplicePhase.play || phase === SplicePhase.waitB;
  if (!mixing) return null;
  return (
    <Animated.View
      entering={FadeInDown.duration(260)}
      exiting={FadeOut.duration(400)}
      style={styles.mixNote}
      pointerEvents="none"
    >
      <Icon name="shuffle-variant" size={14} color={colors.accent} />
      <Txt variant="caption" style={{ color: colors.text }}>
        Mezclando con la siguiente
      </Txt>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.base },
  page: { position: 'absolute', left: 0, right: 0, top: 0, zIndex: 3 },
  trayRule: {
    width: StyleSheet.hairlineWidth,
    height: 20,
    marginHorizontal: 4,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  toolsRule: {
    width: StyleSheet.hairlineWidth,
    height: 24,
    marginHorizontal: 6,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  dim: { backgroundColor: colors.base },
  cinemaTitle: { fontFamily: fonts.condensedBold, fontSize: 32, lineHeight: 36, letterSpacing: -0.3 },
  compactTitle: { position: 'absolute', left: 96, right: 96, alignItems: 'center', paddingTop: 6 },
  compactTitleText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  compactArtist: { fontFamily: fonts.regular, fontSize: 12.5, color: colors.textDim },
  vignette: { position: 'absolute', top: 0, bottom: 0, width: 56 },
  fullWidth: { width: '100%' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 4,
  },
  topSide: {
    width: 84,
    flexDirection: 'row',
    alignItems: 'center',
  },
  topCenter: {
    flex: 1,
    alignItems: 'center',
    minWidth: 0,
    gap: 2,
  },
  albumTrigger: {
    maxWidth: '100%',
    alignItems: 'center',
  },
  topContextLabel: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: 12.5,
    fontFamily: fonts.semibold,
  },
  cassetteFloatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingBottom: 4,
    paddingHorizontal: 16,
  },
  cassetteMiniPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    backgroundColor: 'rgba(18,18,26,0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  cassetteMiniText: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.88)',
  },
  floatTop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    paddingBottom: 16,
    zIndex: 4,
  },
  floatBottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 4,
  },
  coverBody: {
    flex: 1,
    minHeight: 0,
  },
  coverStageBox: {
    flex: 1,
    minHeight: 120,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  deck: {
    width: '100%',
    alignSelf: 'center',
    gap: 9,
  },
  titleRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  miniThumbWrap: {
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
    flexShrink: 0,
  },
  titleMeta: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    gap: 2,
  },
  artistQualityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  artistName: {
    color: 'rgba(255,255,255,0.76)',
    fontSize: 14.5,
  },
  titleActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
  },
  playerDlBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transport: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  playCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 8,
  },
  modesAndToolsRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    // A breath below the transport, so the tools read as their own row.
    marginTop: 10,
  },
  modesScroll: {
    flexGrow: 0,
    flexShrink: 1,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  modesContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    padding: 3,
  },
  modeChip: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeChipActive: {},
  toolsCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },
  toolCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  studioDot: {
    position: 'absolute',
    top: 7,
    right: 7,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  roomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingLeft: 4,
    paddingRight: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: 'rgba(10,9,12,0.55)',
  },
  roomFaces: { flexDirection: 'row' },
  roomFace: { borderRadius: 10, borderWidth: 1, borderColor: 'rgba(10,9,12,0.9)' },
  roomPillText: { fontFamily: fonts.condensedBold, fontSize: 12.5, letterSpacing: 1.6, color: colors.text },
  fxHead: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 },
  fxRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 },
  fxChip: {
    width: '48%',
    flexGrow: 1,
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  fxBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  presets: { gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  preset: {
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 20,
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  coverShadow: {
    shadowColor: '#000',
    shadowOpacity: 0.58,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 14 },
    elevation: 18,
  },
  modeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingBottom: 12 },
  modeCard: {
    width: '48%',
    flexGrow: 1,
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  modeCardMain: { flex: 1, height: '100%', flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14 },
  star: { width: 44, height: '100%', alignItems: 'center', justifyContent: 'center' },
  rates: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingVertical: 8 },
  rate: {
    flexGrow: 1,
    minWidth: 64,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  scrub: {
    position: 'absolute',
    alignSelf: 'center',
    top: '40%',
    zIndex: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: 'rgba(11,11,12,0.82)',
  },
  lockWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: 10 },
  lockHint: { color: 'rgba(255,255,255,0.62)', fontSize: 12 },
  lockFill: { position: 'absolute', left: 0, top: 0, bottom: 0, right: 0, borderRadius: 32 },
  lockBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    backgroundColor: 'rgba(20,20,28,0.92)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  skinStrip: { gap: 10, paddingHorizontal: 16, paddingBottom: 8 },
  skinCard: {
    width: 84,
    gap: 6,
    alignItems: 'center',
    padding: 4,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  skinThumb: { width: 72, height: 46, borderRadius: 7, padding: 5, justifyContent: 'center' },
  skinPaper: { flex: 1, borderRadius: 3, justifyContent: 'center', paddingHorizontal: 3 },
  skinStripe: { height: 9, borderRadius: 2 },
  mixNote: {
    position: 'absolute',
    alignSelf: 'center',
    top: 96,
    zIndex: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.floating,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
    ...glassEdge,
  },
  simNote: {
    position: 'absolute',
    right: 16,
    top: 96,
    zIndex: 6,
    backgroundColor: colors.floating,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
});
