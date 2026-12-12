import { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Player } from '@/audio/engine';
import {
  GENRES,
  rememberStation,
  searchStations,
  stationsByCountry,
  stationsByTag,
  stationTrackId,
  topStations,
  type Station,
} from '@/catalog/radio';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { Artwork } from '@/components/ui/Artwork';
import { Icon } from '@/components/ui/Icon';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import type { Track } from '@/library/types';
import { useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { colors, fonts, useAccent } from '@/theme';

/** País del teléfono ("es-CO" → "CO"); México si no se puede saber. */
function deviceCountry(): string {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale;
    const m = /[-_]([A-Z]{2})\b/.exec(loc);
    return m?.[1] ?? 'MX';
  } catch {
    return 'MX';
  }
}

type Mode = { kind: 'home' } | { kind: 'search'; q: string } | { kind: 'genre'; tag: string };

const StationRow = memo(function StationRow({
  station,
  playing,
  liked,
}: {
  station: Station;
  playing: boolean;
  liked: boolean;
}) {
  const toggleFavorite = useLibrary((s) => s.toggleFavorite);
  const detail = [station.country, station.tags.slice(0, 3).join(', ')].filter(Boolean).join(' · ');
  const quality = [station.codec, station.bitrate ? `${station.bitrate} kbps` : ''].filter(Boolean).join(' ');
  return (
    <Pressable
      onPress={() => {
        tap('select');
        Player.playTracks([rememberStation(station)]);
      }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
      accessibilityLabel={`Escuchar ${station.name}`}
    >
      <Artwork uri={station.favicon} seed={station.name} size={48} radius={10} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong" numberOfLines={1} style={playing && { color: colors.accent }}>
          {station.name}
        </Txt>
        {detail ? (
          <Txt variant="caption" numberOfLines={1}>
            {detail}
          </Txt>
        ) : null}
        {quality ? <Txt style={styles.tag}>{quality.toUpperCase()}</Txt> : null}
      </View>
      <Pressable
        onPress={() => {
          tap('select');
          const id = rememberStation(station);
          toggleFavorite(id);
        }}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={liked ? 'Quitar de tus emisoras' : 'Guardar en tus emisoras'}
      >
        <Icon name={liked ? 'heart' : 'heart-outline'} color={liked ? colors.accent : colors.textMute} />
      </Pressable>
    </Pressable>
  );
});

/** Emisoras guardadas con el corazón: viven en la biblioteca como pistas de radio. */
function useSavedStations(): Track[] {
  const favorites = useLibrary((s) => s.favorites);
  const remote = useLibrary((s) => s.remote);
  return useMemo(
    () =>
      Object.keys(favorites)
        .filter((id) => id.startsWith('radio:'))
        .map((id) => remote[id])
        .filter((t): t is Track => !!t),
    [favorites, remote],
  );
}

export default function Radio() {
  useAccent();
  const country = useMemo(() => deviceCountry(), []);
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<Mode>({ kind: 'home' });
  const [result, setResult] = useState<{ key: string; stations: Station[]; error?: string } | null>(null);
  const favorites = useLibrary((s) => s.favorites);
  const nowId = usePlayer(currentTrackId);
  const saved = useSavedStations();

  useEffect(() => {
    const t = setTimeout(() => {
      const text = q.trim();
      setMode((m) => (text ? { kind: 'search', q: text } : m.kind === 'search' ? { kind: 'home' } : m));
    }, 450);
    return () => clearTimeout(t);
  }, [q]);

  const key = mode.kind === 'home' ? `home:${country}` : mode.kind === 'search' ? `q:${mode.q}` : `g:${mode.tag}`;

  useEffect(() => {
    const ctrl = new AbortController();
    const load =
      mode.kind === 'search'
        ? searchStations(mode.q, ctrl.signal)
        : mode.kind === 'genre'
          ? stationsByTag(mode.tag, ctrl.signal)
          : stationsByCountry(country, ctrl.signal).then((l) => (l.length ? l : topStations(ctrl.signal)));
    load
      .then((stations) => {
        if (!ctrl.signal.aborted)
          setResult({ key, stations, error: stations.length ? undefined : 'No encontramos emisoras.' });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setResult({ key, stations: [], error: 'Sin conexión con el directorio de radio.' });
      });
    return () => ctrl.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const loading = result?.key !== key;
  const title =
    mode.kind === 'search' ? 'Resultados' : mode.kind === 'genre' ? `Género · ${mode.tag}` : `Populares en ${country}`;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Radio" subtitle="Emisoras en vivo de todo el mundo" />
      <View style={styles.search}>
        <Icon name="magnify" size={20} color={colors.textDim} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Nombre de la emisora o #género"
          placeholderTextColor={colors.textMute}
          style={styles.input}
          autoCorrect={false}
          returnKeyType="search"
        />
        {loading ? <ActivityIndicator size="small" color={colors.accent} /> : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        style={{ flexGrow: 0 }}
      >
        <Pressable
          onPress={() => (tap('select'), setQ(''), setMode({ kind: 'home' }))}
          style={[styles.chip, mode.kind === 'home' && { backgroundColor: colors.accentSoft }]}
          accessibilityRole="tab"
          accessibilityState={{ selected: mode.kind === 'home' }}
        >
          <Txt variant="caption" style={mode.kind === 'home' && { color: colors.accent }}>
            Mi país
          </Txt>
        </Pressable>
        {GENRES.map((g) => {
          const on = mode.kind === 'genre' && mode.tag === g;
          return (
            <Pressable
              key={g}
              onPress={() => (tap('select'), setQ(''), setMode({ kind: 'genre', tag: g }))}
              style={[styles.chip, on && { backgroundColor: colors.accentSoft }]}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
            >
              <Txt variant="caption" style={on && { color: colors.accent }}>
                {g}
              </Txt>
            </Pressable>
          );
        })}
      </ScrollView>
      <FlatList
        data={loading ? [] : (result?.stations ?? [])}
        keyExtractor={(s) => s.uuid}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
        initialNumToRender={14}
        ListHeaderComponent={
          <>
            {mode.kind === 'home' && saved.length ? (
              <>
                <Txt variant="label" style={styles.head}>
                  TUS EMISORAS
                </Txt>
                {saved.map((t) => (
                  <Pressable
                    key={t.id}
                    onPress={() => (tap('select'), Player.playTracks(saved.map((x) => x.id), saved.indexOf(t)))}
                    style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
                    accessibilityRole="button"
                    accessibilityLabel={`Escuchar ${t.title}`}
                  >
                    <Artwork uri={t.artwork} seed={t.title} size={48} radius={10} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Txt variant="bodyStrong" numberOfLines={1} style={nowId === t.id && { color: colors.accent }}>
                        {t.title}
                      </Txt>
                      <Txt variant="caption" numberOfLines={1}>
                        {t.artist}
                      </Txt>
                    </View>
                    <Pressable
                      onPress={() => useLibrary.getState().toggleFavorite(t.id)}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel="Quitar de tus emisoras"
                    >
                      <Icon name="heart" color={colors.accent} />
                    </Pressable>
                  </Pressable>
                ))}
              </>
            ) : null}
            <Txt variant="label" style={styles.head}>
              {title.toUpperCase()}
            </Txt>
          </>
        }
        renderItem={({ item }) => {
          const id = stationTrackId(item.uuid);
          return <StationRow station={item} playing={nowId === id} liked={!!favorites[id]} />;
        }}
        ListEmptyComponent={
          loading ? null : (
            <Txt variant="body" style={styles.empty}>
              {result?.error ?? 'Sin resultados.'}
            </Txt>
          )
        }
        ListFooterComponent={
          <Txt variant="caption" style={styles.footer}>
            Directorio de radio-browser.info. Las emisoras transmiten en vivo: no se pueden adelantar ni descargar.
          </Txt>
        }
      />
      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    paddingHorizontal: 12,
    height: 46,
    borderRadius: 12,
    backgroundColor: colors.surface2,
  },
  input: { flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15 },
  chips: { gap: 6, paddingHorizontal: 16, paddingVertical: 10 },
  chip: {
    paddingHorizontal: 12,
    height: 32,
    borderRadius: 16,
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  head: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  tag: {
    alignSelf: 'flex-start',
    fontFamily: fonts.condensed,
    fontSize: 10,
    letterSpacing: 0.6,
    color: colors.textDim,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginTop: 2,
  },
  empty: { color: colors.textDim, textAlign: 'center', padding: 32 },
  footer: { paddingHorizontal: 16, paddingVertical: 20, textAlign: 'center', lineHeight: 18 },
});
