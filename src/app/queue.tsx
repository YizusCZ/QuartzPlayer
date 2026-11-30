/**
 * Fila de reproducción: Spotify-inspired LiquidGlass queue sheet with the
 * active track highlighted at the top, drag-to-reorder upcoming tracks on the
 * UI thread, and four quick action tiles pinned at the bottom.
 */
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { FlatList, Pressable, StyleSheet, View, type ViewProps } from 'react-native';
import { router } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { Player } from '@/audio/engine';
import { Artwork } from '@/components/ui/Artwork';
import { FormatBadge } from '@/components/ui/FormatBadge';
import { Icon, type IconName } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { PlayingBars } from '@/components/ui/PlayingBars';
import { Txt } from '@/components/ui/Txt';
import { useJam } from '@/jam/store';
import { tap } from '@/lib/haptics';
import { formatTime, type Track } from '@/library/types';
import { useEq } from '@/store/eq';
import { useLibrary } from '@/store/library';
import { usePlayer } from '@/store/player';
import { useSettings } from '@/store/settings';
import { useUI } from '@/store/ui';
import { colors, fonts, glassEdge, radius, useAccent } from '@/theme';

const ROW = 66;
const SPRING = { damping: 22, stiffness: 260, mass: 0.7 };

type Drag = { from: SharedValue<number>; y: SharedValue<number>; count: number };

export default function Queue() {
  useAccent();
  const insets = useSafeAreaInsets();
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const playing = usePlayer((s) => s.playing);
  const shuffle = usePlayer((s) => s.shuffle);
  const repeat = usePlayer((s) => s.repeat);
  const fxActive = usePlayer((s) => s.fx.length > 0 || s.nightcore || s.slowed);
  const eqActive = useEq((s) => s.enabled);
  const smartMix = useSettings((s) => s.smartTransitions);
  const jamCode = useJam((s) => (s.status === 'joined' ? s.code : null));
  const local = useLibrary((s) => s.tracks);
  const remote = useLibrary((s) => s.remote);
  const tracks = useMemo(() => ({ ...remote, ...local }), [local, remote]);
  const [showHistory, setShowHistory] = useState(false);
  const [editing, setEditing] = useState(false);

  const current = tracks[queue[index]];
  const upcoming = useMemo(
    () =>
      queue
        .slice(index + 1)
        .map((id, k) => ({ track: tracks[id], at: index + 1 + k }))
        .filter((x): x is { track: Track; at: number } => !!x.track),
    [queue, index, tracks],
  );
  const history = useMemo(
    () =>
      queue
        .slice(0, index)
        .map((id, k) => ({ track: tracks[id], at: k }))
        .filter((x): x is { track: Track; at: number } => !!x.track),
    [queue, index, tracks],
  );
  const remaining = upcoming.reduce((a, x) => a + (x.track.duration || 0), 0);

  const from = useSharedValue(-1);
  const y = useSharedValue(0);
  const drag: Drag = { from, y, count: upcoming.length };

  useEffect(() => {
    from.set(-1);
    y.set(0);
  }, [queue, from, y]);

  const commit = useCallback(
    (a: number, b: number) => {
      tap('medium');
      if (a === b) {
        from.set(-1);
        y.set(0);
        return;
      }
      Player.move(index + 1 + a, index + 1 + b);
    },
    [index, from, y],
  );

  const clearUpcoming = () => {
    tap('select');
    for (let i = queue.length - 1; i > index; i--) Player.removeAt(i);
  };

  const mixOn = smartMix || eqActive || fxActive;

  const header = (
    <View>
      {/* Active Jam banner when inside a listening room */}
      {jamCode ? (
        <Pressable onPress={() => router.push('/jam')} style={[styles.jamBanner, glassEdge]} accessibilityRole="button">
          <Icon name="account-group" size={20} color={colors.accent} />
          <View style={{ flex: 1 }}>
            <Txt variant="bodyStrong">Sala en vivo · {jamCode}</Txt>
            <Txt variant="caption">Escuchando en sincronía</Txt>
          </View>
          <Icon name="chevron-right" size={20} color={colors.textMute} />
        </Pressable>
      ) : null}

      <View style={styles.queueHeadRow}>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="heading" style={{ fontSize: 19 }}>
            Fila de reproducción
          </Txt>
          <Txt variant="caption" numberOfLines={1}>
            {current
              ? `Reproduciendo ${current.album}`
              : `${upcoming.length} canciones · ${formatTime(remaining)}`}
          </Txt>
        </View>
        {upcoming.length > 0 ? (
          <Pressable
            onPress={() => {
              tap('select');
              setEditing((v) => !v);
            }}
            style={[styles.editPill, editing && { backgroundColor: colors.accentSoft, borderColor: colors.accent }]}
            accessibilityRole="button"
          >
            <Txt variant="bodyStrong" style={[{ fontSize: 13 }, editing && { color: colors.accent }]}>
              {editing ? 'Listo' : 'Editar'}
            </Txt>
          </Pressable>
        ) : null}
      </View>

      {/* Active Playing Row */}
      {current ? (
        <View style={styles.activeRow}>
          <Artwork uri={current.artwork} seed={current.album} size={50} radius={7} />
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <PlayingBars playing={playing} />
              <Txt variant="bodyStrong" numberOfLines={1} style={{ color: colors.accent, flexShrink: 1 }}>
                {current.title}
              </Txt>
            </View>
            <View style={styles.meta}>
              <FormatBadge format={current.format} compact />
              <Txt variant="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
                {current.artist}
              </Txt>
            </View>
          </View>
          <Pressable
            onPress={() => {
              tap('medium');
              Player.toggle();
            }}
            style={styles.activePlayBtn}
            accessibilityRole="button"
            accessibilityLabel={playing ? 'Pausar' : 'Reproducir'}
          >
            <Icon name={playing ? 'pause' : 'play'} size={20} color="#121216" />
          </Pressable>
        </View>
      ) : null}

      {editing && upcoming.length > 0 ? (
        <View style={styles.editActions}>
          <Pressable
            onPress={() => {
              const d = new Date();
              const name = `Cola ${d.toLocaleDateString()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
              useLibrary.getState().createPlaylist(
                name,
                queue.filter((id) => tracks[id]),
              );
              useUI.getState().showToast(`Guardada como “${name}”`);
            }}
            style={styles.smallActionPill}
            accessibilityRole="button"
          >
            <Icon name="playlist-plus" size={16} color={colors.text} />
            <Txt variant="caption" style={{ color: colors.text }}>
              Guardar como lista
            </Txt>
          </Pressable>
          <Pressable onPress={clearUpcoming} style={styles.smallActionPill} accessibilityRole="button">
            <Icon name="playlist-remove" size={16} color={colors.danger} />
            <Txt variant="caption" style={{ color: colors.danger }}>
              Vaciar siguientes ({upcoming.length})
            </Txt>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  const footer = history.length ? (
    <View style={{ paddingBottom: 24 }}>
      <Pressable
        onPress={() => setShowHistory((v) => !v)}
        style={styles.historyToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: showHistory }}
      >
        <Icon name="history" size={18} color={colors.textDim} />
        <Txt variant="caption" style={{ flex: 1 }}>
          Ya reproducidas ({history.length})
        </Txt>
        <Icon name={showHistory ? 'chevron-down' : 'chevron-right'} size={18} color={colors.textMute} />
      </Pressable>
      {showHistory
        ? history.map(({ track, at }) => (
            <Pressable
              key={`${track.id}:${at}`}
              onPress={() => Player.jumpTo(at)}
              style={[styles.row, { opacity: 0.55 }]}
              accessibilityRole="button"
            >
              <Artwork uri={track.artwork} seed={track.album} size={46} radius={7} />
              <RowText track={track} />
            </Pressable>
          ))
        : null}
    </View>
  ) : (
    <View style={{ height: 18 }} />
  );

  return (
    <View style={[styles.screen, { paddingTop: insets.top > 30 ? 10 : insets.top + 6 }]}>
      <View style={styles.grip} />
      <View style={styles.topCloseRow}>
        <Txt variant="caption" style={{ flex: 1, color: colors.textDim }}>
          {upcoming.length} en espera · {formatTime(remaining)}
        </Txt>
        <IconButton icon="close" size={22} label="Cerrar" onPress={() => router.back()} />
      </View>

      <DragContext.Provider value={from}>
        <FlatList
          data={upcoming}
          keyExtractor={(x) => `${x.track.id}:${x.at}`}
          ListHeaderComponent={header}
          ListFooterComponent={footer}
          ListEmptyComponent={
            <Txt variant="caption" style={styles.empty}>
              No hay más canciones en espera. Usa «Agregar» abajo para sumar pistas.
            </Txt>
          }
          getItemLayout={(_, i) => ({ length: ROW, offset: ROW * i, index: i })}
          CellRendererComponent={DragCell}
          renderItem={({ item, index: i }) => (
            <QueueRow track={item.track} i={i} at={item.at} editing={editing} drag={drag} onCommit={commit} />
          )}
          removeClippedSubviews={false}
          windowSize={9}
        />
      </DragContext.Provider>

      {/* Bottom 4 LiquidGlass Action Tiles (Mixear · Aleatorio · Repetir · Agregar) */}
      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 10 }]}>
        <BottomActionTile
          icon="tune-vertical"
          label="Mixear"
          active={mixOn}
          onPress={() => {
            router.back();
            setTimeout(() => router.push('/equalizer'), 80);
          }}
        />
        <BottomActionTile
          icon="shuffle-variant"
          label="Modo aleatorio"
          active={shuffle}
          onPress={() => {
            tap('select');
            Player.toggleShuffle();
          }}
        />
        <BottomActionTile
          icon={repeat === 'one' ? 'repeat-once' : 'repeat'}
          label={repeat === 'one' ? 'Repetir 1' : 'Repetir'}
          active={repeat !== 'off'}
          onPress={() => {
            tap('select');
            Player.cycleRepeat();
          }}
        />
        <BottomActionTile
          icon="shimmer"
          label="Agregar canci…"
          onPress={() => {
            router.back();
            setTimeout(() => router.push('/search'), 80);
          }}
        />
      </View>
    </View>
  );
}

function BottomActionTile({
  icon,
  label,
  active,
  onPress,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionTile,
        glassEdge,
        active && { backgroundColor: colors.accentSoft, borderColor: colors.accent },
        pressed && { opacity: 0.78, transform: [{ scale: 0.97 }] },
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon name={icon} size={22} color={active ? colors.accent : '#FFFFFF'} />
      <Txt
        variant="caption"
        numberOfLines={1}
        style={[styles.actionTileLabel, active && { color: colors.accent, fontFamily: fonts.semibold }]}
      >
        {label}
      </Txt>
    </Pressable>
  );
}

const DragContext = createContext<SharedValue<number> | null>(null);

const DragCell = forwardRef<View, ViewProps & { index: number; children?: ReactNode }>(function DragCell(
  { style, index, ...rest },
  _ref,
) {
  const from = useContext(DragContext);
  const lift = useAnimatedStyle(() => ({ zIndex: from && from.value === index ? 10 : 0 }));
  return <Animated.View style={[style, lift]} {...rest} />;
});

function RowText({ track }: { track: Track }) {
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <Txt variant="bodyStrong" numberOfLines={1}>
        {track.title}
      </Txt>
      <View style={styles.meta}>
        {track.video ? <Icon name="play-box-outline" size={14} color={colors.textMute} /> : <FormatBadge format={track.format} compact />}
        <Txt variant="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
          {track.video ? `Video · ${track.artist}` : track.artist}
        </Txt>
      </View>
    </View>
  );
}

function QueueRow({
  track,
  i,
  at,
  editing,
  drag,
  onCommit,
}: {
  track: Track;
  i: number;
  at: number;
  editing: boolean;
  drag: Drag;
  onCommit: (from: number, to: number) => void;
}) {
  const { from, y, count } = drag;
  const lifted = useSharedValue(0);

  const pan = Gesture.Pan()
    .minDistance(0)
    .onBegin(() => {
      from.set(i);
      y.set(0);
      lifted.set(withTiming(1, { duration: 120 }));
    })
    .onUpdate((e) => {
      y.set(e.translationY);
    })
    .onFinalize(() => {
      const to = Math.max(0, Math.min(count - 1, i + Math.round(y.value / ROW)));
      lifted.set(withTiming(0, { duration: 160 }));
      y.set(withSpring((to - i) * ROW, SPRING));
      scheduleOnRN(onCommit, i, to);
    });

  const style = useAnimatedStyle(() => {
    const f = from.value;
    if (f < 0) return { transform: [{ translateY: 0 }, { scale: 1 }], zIndex: 0, shadowOpacity: 0, elevation: 0 };
    if (f === i) {
      return {
        transform: [{ translateY: y.value }, { scale: 1 + lifted.value * 0.03 }],
        zIndex: 10,
        shadowOpacity: 0.4 * lifted.value,
        elevation: 12 * lifted.value,
      };
    }
    const to = Math.max(0, Math.min(count - 1, f + Math.round(y.value / ROW)));
    let shift = 0;
    if (f < i && i <= to) shift = -ROW;
    else if (to <= i && i < f) shift = ROW;
    return {
      transform: [{ translateY: withSpring(shift, SPRING) }, { scale: 1 }],
      zIndex: 0,
      shadowOpacity: 0,
      elevation: 0,
    };
  });

  return (
    <Animated.View style={[styles.rowWrap, style]}>
      <Pressable
        onPress={() => Player.jumpTo(at)}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
        accessibilityRole="button"
        accessibilityLabel={`${track.title}, ${track.artist}`}
      >
        <Artwork uri={track.artwork} seed={track.album} size={46} radius={7} />
        <RowText track={track} />
        {editing ? (
          <IconButton
            icon="minus-circle-outline"
            size={20}
            color={colors.danger}
            label="Quitar de la cola"
            onPress={() => Player.removeAt(at)}
          />
        ) : null}
        <GestureDetector gesture={pan}>
          <View style={styles.handle} accessibilityLabel="Arrastrar para reordenar" accessibilityRole="adjustable">
            <Icon name="menu" size={21} color={colors.textDim} />
          </View>
        </GestureDetector>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.floating },
  grip: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.surface3,
    marginBottom: 2,
  },
  topCloseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 18,
    paddingRight: 8,
  },
  jamBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.surface2,
  },
  queueHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 10,
  },
  editPill: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  activeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  activePlayBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  editActions: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  smallActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: colors.surface2,
  },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowWrap: {
    shadowColor: '#000',
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  row: { height: ROW, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 18, paddingRight: 6 },
  handle: { width: 42, height: ROW, alignItems: 'center', justifyContent: 'center' },
  historyToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
    marginHorizontal: 16,
    paddingHorizontal: 14,
    height: 44,
    borderRadius: 12,
    backgroundColor: colors.surface2,
  },
  empty: { textAlign: 'center', paddingVertical: 28, paddingHorizontal: 24 },
  bottomBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.floating,
  },
  actionTile: {
    flex: 1,
    height: 62,
    borderRadius: 14,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 6,
  },
  actionTileLabel: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.82)',
    textAlign: 'center',
  },
});
