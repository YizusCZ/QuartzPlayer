/**
 * Editar una lista: nombre, imagen y canciones (arrastrar para reordenar y quitar,
 * igual que en la cola). También exportar a CSV y eliminar la lista.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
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
import { PlaylistCoverEditor } from '@/components/cassette/PlaylistCoverEditor';
import { Artwork } from '@/components/ui/Artwork';
import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { exportPlaylistsCsv } from '@/lib/playlistCsv';
import { forgetUserFile } from '@/lib/userMedia';
import { formatTime, type Track } from '@/library/types';
import { trackById, useLibrary } from '@/store/library';
import { colors, fonts, radius, useAccent } from '@/theme';

const ROW = 64;
const SPRING = { damping: 22, stiffness: 260, mass: 0.7 };

type Drag = { from: SharedValue<number>; y: SharedValue<number>; count: number };

function EditRow({
  track,
  i,
  drag,
  onCommit,
  onRemove,
}: {
  track: Track | undefined;
  i: number;
  drag: Drag;
  onCommit: (from: number, to: number) => void;
  onRemove: (i: number) => void;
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
    if (f < 0) return { transform: [{ translateY: 0 }, { scale: 1 }], zIndex: 0, elevation: 0 };
    if (f === i) {
      return {
        transform: [{ translateY: y.value }, { scale: 1 + lifted.value * 0.03 }],
        zIndex: 10,
        elevation: 12 * lifted.value,
      };
    }
    const to = Math.max(0, Math.min(count - 1, f + Math.round(y.value / ROW)));
    let shift = 0;
    if (f < i && i <= to) shift = -ROW;
    else if (to <= i && i < f) shift = ROW;
    return { transform: [{ translateY: withSpring(shift, SPRING) }, { scale: 1 }], zIndex: 0, elevation: 0 };
  });

  return (
    <Animated.View style={[styles.rowWrap, style]}>
      <View style={styles.row}>
        <IconButton
          icon="minus-circle-outline"
          size={22}
          color={colors.danger}
          label={`Quitar ${track?.title ?? 'canción'} de la lista`}
          onPress={() => onRemove(i)}
        />
        <Artwork uri={track?.artwork} seed={track?.album ?? ''} size={44} radius={7} />
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="bodyStrong" numberOfLines={1}>
            {track?.title ?? 'Canción no disponible'}
          </Txt>
          <Txt variant="caption" numberOfLines={1}>
            {[track?.artist, track?.duration ? formatTime(track.duration) : ''].filter(Boolean).join(' · ')}
          </Txt>
        </View>
        <GestureDetector gesture={pan}>
          <View style={styles.handle} accessibilityLabel="Arrastrar para reordenar" accessibilityRole="adjustable">
            <Icon name="menu" size={22} color={colors.textDim} />
          </View>
        </GestureDetector>
      </View>
    </Animated.View>
  );
}

export default function PlaylistEdit() {
  useAccent();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const playlist = useLibrary((s) => s.playlists.find((p) => p.id === id));
  const tracks = useLibrary((s) => s.tracks);
  const remote = useLibrary((s) => s.remote);
  const [name, setName] = useState(playlist?.name ?? '');

  const items = useMemo(
    () => (playlist?.trackIds ?? []).map((tid) => trackById({ tracks, remote }, tid)),
    [playlist?.trackIds, tracks, remote],
  );

  const from = useSharedValue(-1);
  const y = useSharedValue(0);
  const drag: Drag = { from, y, count: items.length };

  useEffect(() => {
    from.set(-1);
    y.set(0);
  }, [playlist?.trackIds, from, y]);

  const commit = useCallback(
    (a: number, b: number) => {
      tap('medium');
      if (a !== b && playlist) useLibrary.getState().movePlaylistTrack(playlist.id, a, b);
      else {
        from.set(-1);
        y.set(0);
      }
    },
    [playlist, from, y],
  );

  const remove = useCallback(
    (i: number) => {
      if (!playlist) return;
      tap('select');
      useLibrary.getState().removeFromPlaylist(playlist.id, i);
    },
    [playlist],
  );

  if (!playlist) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Editar lista" />
        <Txt variant="body" style={styles.empty}>
          Esta lista ya no existe.
        </Txt>
      </View>
    );
  }

  const saveName = () => {
    const n = name.trim();
    if (n && n !== playlist.name) useLibrary.getState().renamePlaylist(playlist.id, n);
    else setName(playlist.name);
  };

  const total = items.reduce((a, t) => a + (t?.duration ?? 0), 0);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader
        title="Editar lista"
        subtitle={`${items.length} canciones · ${formatTime(total)}`}
        right={
          <Pressable
            onPress={() => (saveName(), router.back())}
            style={styles.done}
            accessibilityRole="button"
            accessibilityLabel="Listo"
          >
            <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
              Listo
            </Txt>
          </Pressable>
        }
      />
      <FlatList
        data={items}
        keyExtractor={(t, i) => `${t?.id ?? 'x'}:${i}`}
        contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}
        removeClippedSubviews={false}
        ListHeaderComponent={
          <View style={{ gap: 16, paddingBottom: 8 }}>
            <View style={styles.cover}>
              <PlaylistCoverEditor
                playlist={playlist}
                count={items.length}
                duration={total}
                size={180}
                radius={radius.md}
              />
            </View>
            <View style={styles.field}>
              <Txt variant="label">NOMBRE</Txt>
              <TextInput
                value={name}
                onChangeText={setName}
                onBlur={saveName}
                onSubmitEditing={saveName}
                returnKeyType="done"
                placeholder="Nombre de la lista"
                placeholderTextColor={colors.textMute}
                style={styles.input}
                maxLength={80}
              />
            </View>
            <View style={styles.actions}>
              <Pressable
                onPress={() => router.push({ pathname: '/pick-songs', params: { playlist: playlist.id } })}
                style={styles.action}
                accessibilityRole="button"
              >
                <Icon name="playlist-plus" size={18} color={colors.accent} />
                <Txt variant="caption" style={{ color: colors.text }}>
                  Añadir canciones
                </Txt>
              </Pressable>
              <Pressable
                onPress={() => void exportPlaylistsCsv([playlist])}
                style={styles.action}
                accessibilityRole="button"
              >
                <Icon name="file-delimited-outline" size={18} color={colors.accent} />
                <Txt variant="caption" style={{ color: colors.text }}>
                  Exportar CSV
                </Txt>
              </Pressable>
              <Pressable
                onPress={() =>
                  Alert.alert('Eliminar lista', `¿Eliminar “${playlist.name}”? Las canciones no se borran.`, [
                    { text: 'Cancelar', style: 'cancel' },
                    {
                      text: 'Eliminar',
                      style: 'destructive',
                      onPress: () => {
                        forgetUserFile(playlist.cover);
                        useLibrary.getState().deletePlaylist(playlist.id);
                        router.dismiss(2);
                      },
                    },
                  ])
                }
                style={styles.action}
                accessibilityRole="button"
              >
                <Icon name="delete-outline" size={18} color={colors.danger} />
                <Txt variant="caption" style={{ color: colors.danger }}>
                  Eliminar
                </Txt>
              </Pressable>
            </View>
            <Txt variant="label" style={{ paddingHorizontal: 16 }}>
              CANCIONES · ARRASTRA PARA ORDENAR
            </Txt>
          </View>
        }
        renderItem={({ item, index }) => (
          <EditRow track={item} i={index} drag={drag} onCommit={commit} onRemove={remove} />
        )}
        ListEmptyComponent={
          <Txt variant="body" style={styles.empty}>
            La lista está vacía.
          </Txt>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  done: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    marginRight: 6,
  },
  cover: { alignItems: 'center', paddingTop: 8 },
  field: { paddingHorizontal: 16, gap: 6 },
  input: {
    height: 48,
    borderRadius: 12,
    paddingHorizontal: 14,
    backgroundColor: colors.surface2,
    color: colors.text,
    fontFamily: fonts.semibold,
    fontSize: 17,
  },
  actions: { flexDirection: 'row', gap: 8, paddingHorizontal: 16 },
  action: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: colors.surface2,
  },
  rowWrap: { height: ROW, backgroundColor: colors.bg },
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 6, paddingRight: 8 },
  handle: { width: 44, height: ROW, alignItems: 'center', justifyContent: 'center' },
  empty: { color: colors.textDim, textAlign: 'center', padding: 32 },
});
