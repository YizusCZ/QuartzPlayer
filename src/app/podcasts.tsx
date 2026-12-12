import { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Player } from '@/audio/engine';
import {
  episodeTrackId,
  loadFeed,
  rememberEpisodes,
  PODCAST_GENRES,
  searchPodcasts,
  topPodcasts,
  usePodcasts,
  type Episode,
  type Feed,
  type Podcast,
} from '@/catalog/podcasts';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { Artwork } from '@/components/ui/Artwork';
import { Icon } from '@/components/ui/Icon';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { formatTime } from '@/library/types';
import { currentTrackId, usePlayer } from '@/store/player';
import { colors, fonts, useAccent } from '@/theme';

function storeCountry(): string {
  try {
    const m = /[-_]([A-Z]{2})\b/.exec(Intl.DateTimeFormat().resolvedOptions().locale);
    return (m?.[1] ?? 'MX').toLowerCase();
  } catch {
    return 'mx';
  }
}

const PodcastRow = memo(function PodcastRow({ p, onOpen }: { p: Podcast; onOpen: (p: Podcast) => void }) {
  return (
    <Pressable
      onPress={() => (tap('select'), onOpen(p))}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
      accessibilityLabel={`${p.title}, ${p.author}`}
    >
      <Artwork uri={p.artwork} seed={p.title} size={56} radius={10} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong" numberOfLines={2}>
          {p.title}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          {[p.author, p.genre].filter(Boolean).join(' · ')}
        </Txt>
      </View>
      <Icon name="chevron-right" color={colors.textMute} />
    </Pressable>
  );
});

function dateLabel(ms?: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Episodios de un programa, con suscripción y progreso de cada uno. */
function Show({ podcast, onBack }: { podcast: Podcast; onBack: () => void }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const subscribed = usePodcasts((s) => s.subs.some((x) => x.id === podcast.id));
  const progress = usePodcasts((s) => s.progress);
  const finished = usePodcasts((s) => s.finished);
  const nowId = usePlayer(currentTrackId);

  useEffect(() => {
    const ctrl = new AbortController();
    loadFeed(podcast, ctrl.signal)
      .then((f) => !ctrl.signal.aborted && setFeed(f))
      .catch(() => !ctrl.signal.aborted && setError('No se pudo leer el feed de este podcast.'));
    return () => ctrl.abort();
  }, [podcast]);

  const show = feed?.podcast ?? podcast;
  const play = (index: number) => {
    if (!feed) return;
    tap('select');
    // La cola sigue en orden cronológico desde el episodio elegido hacia los más recientes.
    const ids = rememberEpisodes(show, feed.episodes);
    Player.playTracks(ids.slice(0, index + 1).reverse(), 0);
  };

  return (
    <FlatList
      data={feed?.episodes ?? []}
      keyExtractor={(e) => e.guid}
      contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
      initialNumToRender={12}
      ListHeaderComponent={
        <View style={styles.hero}>
          <Pressable onPress={onBack} style={styles.back} accessibilityRole="button" hitSlop={8}>
            <Icon name="arrow-left" size={18} color={colors.textDim} />
            <Txt variant="caption">Volver a la búsqueda</Txt>
          </Pressable>
          <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
            <Artwork uri={show.artwork} seed={show.title} size={96} radius={14} />
            <View style={{ flex: 1, gap: 4 }}>
              <Txt variant="title" numberOfLines={3}>
                {show.title}
              </Txt>
              <Txt variant="caption" numberOfLines={1}>
                {show.author}
              </Txt>
            </View>
          </View>
          <Pressable
            onPress={() => {
              tap('select');
              const st = usePodcasts.getState();
              if (subscribed) st.unsubscribe(show.id);
              else st.subscribe(show);
            }}
            style={[styles.sub, subscribed ? { backgroundColor: colors.surface2 } : { backgroundColor: colors.accent }]}
            accessibilityRole="button"
          >
            <Icon name={subscribed ? 'check' : 'plus'} size={18} color={subscribed ? colors.text : colors.onAccent} />
            <Txt variant="bodyStrong" style={{ color: subscribed ? colors.text : colors.onAccent }}>
              {subscribed ? 'Suscrito' : 'Suscribirse'}
            </Txt>
          </Pressable>
          {!feed && !error ? <ActivityIndicator color={colors.accent} style={{ marginTop: 20 }} /> : null}
          {error ? (
            <Txt variant="body" style={styles.empty}>
              {error}
            </Txt>
          ) : null}
        </View>
      }
      renderItem={({ item, index }: { item: Episode; index: number }) => {
        const id = episodeTrackId(show, item);
        const at = progress[id];
        const done = !!finished[id];
        const meta = [
          dateLabel(item.publishedAt),
          item.duration ? formatTime(item.duration) : '',
          at ? `vas en ${formatTime(at)}` : done ? 'escuchado' : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <Pressable
            onPress={() => play(index)}
            style={({ pressed }) => [styles.episode, pressed && { backgroundColor: colors.surface2 }]}
            accessibilityRole="button"
            accessibilityLabel={`Escuchar ${item.title}`}
          >
            <View style={{ flex: 1, gap: 3 }}>
              <Txt
                variant="bodyStrong"
                numberOfLines={2}
                style={[nowId === id && { color: colors.accent }, done && { opacity: 0.55 }]}
              >
                {item.title}
              </Txt>
              {item.description ? (
                <Txt variant="caption" numberOfLines={2}>
                  {item.description}
                </Txt>
              ) : null}
              <Txt variant="caption" style={{ color: colors.textMute }}>
                {meta}
              </Txt>
              {at && item.duration ? (
                <View style={styles.bar}>
                  <View style={[styles.barFill, { width: `${Math.min(100, (at / item.duration) * 100)}%` }]} />
                </View>
              ) : null}
            </View>
            <Icon name={nowId === id ? 'volume-high' : 'play-circle-outline'} size={30} color={colors.accent} />
          </Pressable>
        );
      }}
    />
  );
}

export default function Podcasts() {
  useAccent();
  const country = useMemo(() => storeCountry(), []);
  const subs = usePodcasts((s) => s.subs);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Podcast | null>(null);
  const [result, setResult] = useState<{ key: string; list: Podcast[]; error?: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 450);
    return () => clearTimeout(t);
  }, [q]);

  const key = query ? `q:${query}` : `top:${country}`;
  useEffect(() => {
    const ctrl = new AbortController();
    (query ? searchPodcasts(query, ctrl.signal) : topPodcasts(country, ctrl.signal))
      .then(
        (list) => !ctrl.signal.aborted && setResult({ key, list, error: list.length ? undefined : 'Sin resultados.' }),
      )
      .catch(() => !ctrl.signal.aborted && setResult({ key, list: [], error: 'Sin conexión.' }));
    return () => ctrl.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const cachedTop = usePodcasts((s) => (s.top?.country === country ? s.top.list : undefined));
  const loading = result?.key !== key;
  // Mientras llega el ranking, se muestra el último que se guardó.
  const shown = loading ? (query ? [] : (cachedTop ?? [])) : (result?.list ?? []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Podcasts" subtitle="Escucha y retoma donde lo dejaste" />
      {open ? (
        <Show podcast={open} onBack={() => setOpen(null)} />
      ) : (
        <>
          <View style={styles.search}>
            <Icon name="magnify" size={20} color={colors.textDim} />
            <TextInput
              value={q}
              onChangeText={setQ}
              placeholder="Buscar podcasts"
              placeholderTextColor={colors.textMute}
              style={styles.input}
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => setQuery(q.trim())}
            />
            {loading ? <ActivityIndicator size="small" color={colors.accent} /> : null}
            {q ? (
              <Pressable onPress={() => (setQ(''), setQuery(''))} hitSlop={8} accessibilityLabel="Borrar búsqueda">
                <Icon name="close-circle" size={18} color={colors.textDim} />
              </Pressable>
            ) : null}
          </View>
          <FlatList
            data={shown}
            keyExtractor={(p) => p.id}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
            ListHeaderComponent={
              <>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.genres}
                  keyboardShouldPersistTaps="handled"
                >
                  {PODCAST_GENRES.map((g) => {
                    const on = query.toLowerCase() === g.toLowerCase();
                    return (
                      <Pressable
                        key={g}
                        onPress={() => (on ? (setQ(''), setQuery('')) : (setQ(g), setQuery(g)))}
                        style={[styles.genre, on && { backgroundColor: colors.accent }]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                      >
                        <Txt variant="caption" style={{ color: on ? colors.onAccent : colors.text }}>
                          {g}
                        </Txt>
                      </Pressable>
                    );
                  })}
                </ScrollView>
                {!query && subs.length ? (
                  <>
                    <Txt variant="label" style={styles.head}>
                      TUS SUSCRIPCIONES
                    </Txt>
                    {subs.map((p) => (
                      <PodcastRow key={p.id} p={p} onOpen={setOpen} />
                    ))}
                  </>
                ) : null}
                <Txt variant="label" style={styles.head}>
                  {query ? 'RESULTADOS' : 'LOS MÁS ESCUCHADOS'}
                </Txt>
              </>
            }
            renderItem={({ item }) => <PodcastRow p={item} onOpen={setOpen} />}
            ListEmptyComponent={
              loading && !shown.length ? (
                <ActivityIndicator color={colors.accent} style={{ padding: 32 }} />
              ) : loading ? null : (
                <Txt variant="body" style={styles.empty}>
                  {result?.error ?? 'Sin resultados.'}
                </Txt>
              )
            }
          />
        </>
      )}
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
    marginBottom: 6,
    paddingHorizontal: 12,
    height: 46,
    borderRadius: 12,
    backgroundColor: colors.surface2,
  },
  input: { flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15 },
  head: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  genres: { gap: 8, paddingHorizontal: 16, paddingTop: 6 },
  genre: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  hero: { padding: 16, gap: 14 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sub: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 44,
    borderRadius: 22,
  },
  episode: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  bar: { height: 3, borderRadius: 2, backgroundColor: colors.surface3, overflow: 'hidden', marginTop: 4 },
  barFill: { height: 3, backgroundColor: colors.accent },
  empty: { color: colors.textDim, textAlign: 'center', padding: 32 },
});
