import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Player, prefetchStream } from '@/audio/engine';
import { cancelYtDownload, confirmDeleteDownloads, useYtDownloads, useYtInLibrary } from '@/catalog/ytDownloads';
import { BottomDock, useDockInset } from '@/components/TabBar';
import { PlaylistCover } from '@/components/cassette/PlaylistCover';
import { Artwork } from '@/components/ui/Artwork';
import { FormatBadge, HiResMark } from '@/components/ui/FormatBadge';
import { Icon } from '@/components/ui/Icon';
import { PlayingBars } from '@/components/ui/PlayingBars';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { friendlyError } from '@/lib/net';
import { matchLocalTrack, openUnifiedArtist } from '@/lib/unifiedCatalog';
import { groupTracks, searchTracks, type Group } from '@/library/selectors';
import { type Track } from '@/library/types';
import { useAlbumMotion, useArtistMedia } from '@/media/motion';
import { useLibrary, type Playlist } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { useSettings } from '@/store/settings';
import { useUI } from '@/store/ui';
import { colors, fonts, glassEdge, useAccent } from '@/theme';
import { openCollection, playYt } from '@/youtube/components';
import {
  search as ytSearch,
  searchSongs as ytSearchSongs,
  suggestions as ytSuggestions,
  toTrack,
  type SearchKind,
  type YtCollection,
  type YtItem,
  type YtSong,
} from '@/youtube/music';

export type SearchScope = 'youtube' | 'local';
export type UnifiedFilter = 'Todo' | 'Canciones' | 'Artistas' | 'Álbumes' | 'Vídeos' | 'Listas';

const YT_FILTERS: UnifiedFilter[] = ['Todo', 'Canciones', 'Artistas', 'Álbumes', 'Vídeos', 'Listas'];
const LOCAL_FILTERS: UnifiedFilter[] = ['Todo', 'Canciones', 'Artistas', 'Álbumes', 'Listas'];

const YT_KINDS: { kind: SearchKind; filter: UnifiedFilter }[] = [
  { kind: 'songs', filter: 'Canciones' },
  { kind: 'artists', filter: 'Artistas' },
  { kind: 'albums', filter: 'Álbumes' },
  { kind: 'videos', filter: 'Vídeos' },
  { kind: 'playlists', filter: 'Listas' },
];

type YtFound = {
  query: string;
  byFilter: Partial<Record<UnifiedFilter, YtItem[]>>;
  pending: boolean;
  error?: string;
};

const ytCache = new Map<string, YtFound>();
const suggestionCache = new Map<string, string[]>();
const recentQueries: string[] = [];

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 40) map.delete(map.keys().next().value as string);
}

function saveRecentQuery(raw: string) {
  const clean = raw.trim();
  if (!clean) return;
  const idx = recentQueries.findIndex((x) => x.toLowerCase() === clean.toLowerCase());
  if (idx >= 0) recentQueries.splice(idx, 1);
  recentQueries.unshift(clean);
  if (recentQueries.length > 10) recentQueries.pop();
}

function normalizeFilter(raw?: string): UnifiedFilter {
  if (!raw) return 'Todo';
  if (raw === 'Listas de reproducción' || raw === 'Listas') return 'Listas';
  if ((YT_FILTERS as string[]).includes(raw)) return raw as UnifiedFilter;
  return 'Todo';
}

function fold(s: string) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function onlyKind(kind: SearchKind, items: YtItem[]): YtItem[] {
  if (kind === 'songs') return items.filter((x) => x.kind === 'song');
  if (kind === 'videos') return items.flatMap((x) => (x.kind === 'song' ? [{ ...x, video: true }] : []));
  return items.filter((x) => x.kind === 'collection');
}

function SuggestionText({ suggestion, typed }: { suggestion: string; typed: string }) {
  const fSug = fold(suggestion);
  const fTyp = fold(typed.trim());
  if (fTyp && fSug.startsWith(fTyp)) {
    const head = suggestion.slice(0, typed.trim().length);
    const tail = suggestion.slice(typed.trim().length);
    return (
      <Txt numberOfLines={1} style={styles.suggestionLabel}>
        <Txt variant="bodyStrong" style={{ fontSize: 16 }}>
          {head}
        </Txt>
        <Txt style={{ color: colors.textDim, fontSize: 16 }}>{tail}</Txt>
      </Txt>
    );
  }
  return (
    <Txt variant="body" numberOfLines={1} style={styles.suggestionLabel}>
      {suggestion}
    </Txt>
  );
}

const YtResultSongRow = memo(function YtResultSongRow({ song, onPress }: { song: YtSong; onPress: () => void }) {
  const localMatch = useLibrary((s) => (!song.video ? matchLocalTrack(s.tracks, song) : undefined));
  const nowId = usePlayer(currentTrackId);
  const playing = usePlayer((s) => s.playing);
  const isCurrent = nowId === `yt:${song.videoId}` || (!!localMatch && nowId === localMatch.id);
  const dlState = useYtDownloads((s) => s.items[song.videoId]);
  const inLib = useYtInLibrary(song.videoId) || !!localMatch;
  const isDone = inLib || dlState?.status === 'done';
  const isBusy =
    !inLib && (dlState?.status === 'downloading' || dlState?.status === 'resolving' || dlState?.status === 'queued');

  const openMenu = () => {
    if (localMatch) {
      useUI.getState().openActions(localMatch.id);
      return;
    }
    const t = toTrack(song);
    useLibrary.getState().addRemote([t]);
    useUI.getState().openActions(t.id);
  };

  return (
    <Pressable
      onPress={onPress}
      // The finger is down: start fetching its stream now, a moment before the tap ends.
      onPressIn={() => !localMatch && prefetchStream(toTrack(song), false)}
      onLongPress={openMenu}
      style={({ pressed }) => [styles.resultRow, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
      accessibilityLabel={`${song.title}, ${song.artist}`}
    >
      <View>
        <Artwork
          uri={localMatch?.artwork ?? song.thumbnail}
          fallbackUri={song.thumbnail}
          seed={song.title}
          size={50}
          radius={8}
        />
        {isCurrent ? (
          <View style={styles.playingOverlay}>
            <PlayingBars playing={playing} />
          </View>
        ) : null}
      </View>
      <View style={styles.resultMeta}>
        <Txt variant="bodyStrong" numberOfLines={1} style={isCurrent && { color: colors.accent }}>
          {song.title}
        </Txt>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {localMatch ? <FormatBadge format={localMatch.format} compact /> : null}
          <Txt variant="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
            {song.video ? 'Vídeo' : 'Canción'} · {song.artist}
            {song.album && song.album !== song.title ? ` · ${song.album}` : ''}
          </Txt>
        </View>
      </View>
      {isBusy || isDone ? (
        <Pressable
          hitSlop={8}
          onPress={() => {
            tap('select');
            if (isBusy) cancelYtDownload(song.videoId);
            else if (useYtDownloads.getState().downloaded[song.videoId]) {
              confirmDeleteDownloads([song.videoId], { title: song.title, artwork: song.thumbnail });
            }
          }}
          style={styles.dlStatus}
          accessibilityRole="button"
        >
          {isBusy ? (
            <ActivityIndicator size={13} color={colors.accent} />
          ) : (
            <Icon name="check-circle" size={17} color={colors.accent} />
          )}
        </Pressable>
      ) : null}
      {song.video ? (
        <Pressable
          hitSlop={8}
          onPress={() => {
            playYt([song], 0);
            router.push({ pathname: '/player', params: { mode: 'video' } });
          }}
          style={styles.videoChip}
          accessibilityRole="button"
          accessibilityLabel="Ver videoclip"
        >
          <Icon name="play-box-outline" size={20} color={colors.accent} />
        </Pressable>
      ) : null}
      <Pressable
        hitSlop={10}
        onPress={openMenu}
        style={styles.moreBtn}
        accessibilityRole="button"
        accessibilityLabel="Más opciones"
      >
        <Icon name="dots-vertical" size={20} color={colors.textMute} />
      </Pressable>
    </Pressable>
  );
});

const YtResultCollectionRow = memo(function YtResultCollectionRow({
  item,
  onSelect,
}: {
  item: YtCollection;
  onSelect: () => void;
}) {
  const round = item.page === 'artist';
  const kindLabel =
    item.page === 'artist' ? 'Artista' : item.page === 'album' ? 'Álbum' : item.page === 'playlist' ? 'Lista' : '';
  const cleanSub = item.subtitle.replace(/^(Artista|Álbum|Lista de reproducción|EP|Sencillo)\s*·?\s*/i, '').trim();

  return (
    <Pressable
      onPress={() => {
        onSelect();
        openCollection(item);
      }}
      style={({ pressed }) => [styles.resultRow, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${item.subtitle}`}
    >
      <Artwork uri={item.thumbnail} seed={item.title} size={50} radius={round ? 25 : 8} />
      <View style={styles.resultMeta}>
        <Txt variant="bodyStrong" numberOfLines={1}>
          {item.title}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          {[kindLabel, cleanSub].filter(Boolean).join(' · ') || item.subtitle}
        </Txt>
      </View>
      <Icon name="chevron-right" size={22} color={colors.textMute} />
    </Pressable>
  );
});

const LocalArtistResultRow = memo(function LocalArtistResultRow({
  group,
  onPress,
}: {
  group: Group;
  onPress: () => void;
}) {
  const media = useArtistMedia(group.title, { background: true });
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.resultRow, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
    >
      <Artwork uri={media?.artwork ?? group.artwork} seed={group.title} size={50} radius={25} />
      <View style={styles.resultMeta}>
        <Txt variant="bodyStrong" numberOfLines={1}>
          {group.title}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          Artista · {group.subtitle}
        </Txt>
      </View>
      {group.hiRes ? <HiResMark size="sm" /> : null}
      <Icon name="chevron-right" size={22} color={colors.textMute} />
    </Pressable>
  );
});

const LocalAlbumResultRow = memo(function LocalAlbumResultRow({
  group,
  onPress,
}: {
  group: Group;
  onPress: () => void;
}) {
  const first = group.tracks[0];
  const motion = useAlbumMotion(first?.albumArtist ?? first?.artist, group.title, { background: true });
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.resultRow, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
    >
      <Artwork
        uri={motion?.artwork ?? group.artwork}
        fallbackUri={group.artwork}
        seed={group.title}
        size={50}
        radius={8}
      />
      <View style={styles.resultMeta}>
        <Txt variant="bodyStrong" numberOfLines={1}>
          {group.title}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          Álbum · {group.subtitle}
        </Txt>
      </View>
      {group.hiRes ? <HiResMark size="sm" /> : null}
      <Icon name="chevron-right" size={22} color={colors.textMute} />
    </Pressable>
  );
});

type LocalUnifiedItem =
  | { type: 'artist'; key: string; group: Group }
  | { type: 'album'; key: string; group: Group }
  | { type: 'playlist'; key: string; playlist: Playlist; count: number }
  | { type: 'song'; key: string; track: Track; songIndex: number };

type YtUnifiedItem =
  | { type: 'collection'; key: string; item: YtCollection }
  | { type: 'song'; key: string; song: YtSong; pool: YtSong[]; index: number };

export default function Search() {
  useAccent();
  const insets = useSafeAreaInsets();
  const dockInset = useDockInset();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{ scope?: SearchScope; q?: string; filter?: string; tab?: string }>();
  // Opened from the tab bar: a place of its own, no back arrow and no keyboard jumping up.
  const asTab = params.tab === '1';
  const homeTab = useSettings((s) => s.homeTab);

  const initialScope: SearchScope =
    params.scope === 'youtube' || params.scope === 'local' ? params.scope : homeTab === 'youtube' ? 'youtube' : 'local';

  const [scope, setScope] = useState<SearchScope>(initialScope);
  const [q, setQ] = useState(params.q ?? '');
  const [ytQuery, setYtQuery] = useState((params.q ?? '').trim());
  const [filter, setFilter] = useState<UnifiedFilter>(() => normalizeFilter(params.filter));
  const [inputFocused, setInputFocused] = useState(!params.q);
  const [ytFound, setYtFound] = useState<YtFound | null>(null);
  const [ytHintsState, setYtHintsState] = useState<{ q: string; items: string[] } | null>(null);
  const [, bumpRecent] = useState(0);
  const inputRef = useRef<TextInput>(null);

  const paramSig = `${params.scope ?? ''}\u0000${params.q ?? ''}\u0000${params.filter ?? ''}`;
  const [prevSig, setPrevSig] = useState(paramSig);
  if (prevSig !== paramSig) {
    setPrevSig(paramSig);
    if (params.scope === 'youtube' || params.scope === 'local') setScope(params.scope);
    if (params.q !== undefined) {
      setQ(params.q);
      setYtQuery(params.q.trim());
      if (params.q.trim()) setInputFocused(false);
    }
    if (params.filter !== undefined) setFilter(normalizeFilter(params.filter));
  }
  useEffect(() => {
    if (params.q?.trim()) saveRecentQuery(params.q);
  }, [params.q]);

  // Animated underline indicator for YOUTUBE MUSIC | TU BIBLIOTECA
  const tabW = width / 2;
  const tabOffset = useSharedValue(initialScope === 'youtube' ? 0 : tabW);
  useEffect(() => {
    tabOffset.value = withSpring(scope === 'youtube' ? 0 : tabW, { damping: 22, stiffness: 260 });
  }, [scope, tabW, tabOffset]);
  const indicatorStyle = useAnimatedStyle(() => ({
    width: tabW,
    transform: [{ translateX: tabOffset.value }],
  }));

  const switchScope = (next: SearchScope) => {
    if (next === scope) return;
    tap('select');
    setScope(next);
    if (next === 'local' && filter === 'Vídeos') setFilter('Todo');
  };

  /* ───────── Local Library Data ───────── */
  const tracksMap = useLibrary((s) => s.tracks);
  const remoteMap = useLibrary((s) => s.remote);
  const playlists = useLibrary((s) => s.playlists);
  const nowId = usePlayer(currentTrackId);
  const playing = usePlayer((s) => s.playing);
  const openActions = useUI((s) => s.openActions);

  const localQuery = useDeferredValue(q.trim());
  const allTracks = useMemo(() => Object.values(tracksMap), [tracksMap]);
  const allArtists = useMemo(() => groupTracks(allTracks, 'artists'), [allTracks]);
  const allAlbums = useMemo(() => groupTracks(allTracks, 'albums'), [allTracks]);

  const localMatches = useMemo(() => {
    const terms = fold(localQuery).split(/\s+/).filter(Boolean);
    if (!terms.length)
      return { songs: [] as Track[], artists: [] as Group[], albums: [] as Group[], lists: [] as Playlist[] };
    const matchText = (hay: string) => {
      const f = fold(hay);
      return terms.every((t) => f.includes(t));
    };
    return {
      songs: searchTracks(allTracks, localQuery).slice(0, 150),
      artists: allArtists.filter((g) => matchText(g.title)).slice(0, 30),
      albums: allAlbums.filter((g) => matchText(`${g.title} ${g.subtitle}`)).slice(0, 40),
      lists: playlists.filter((p) => matchText(p.name)).slice(0, 20),
    };
  }, [localQuery, allTracks, allArtists, allAlbums, playlists]);

  const localSongIds = useMemo(() => localMatches.songs.map((t) => t.id), [localMatches.songs]);

  const localItems = useMemo<LocalUnifiedItem[]>(() => {
    if (!localQuery) return [];
    const out: LocalUnifiedItem[] = [];
    if (filter === 'Todo' || filter === 'Canciones') {
      localMatches.songs.forEach((track, songIndex) =>
        out.push({ type: 'song', key: `sng:${track.id}`, track, songIndex }),
      );
    }
    if (filter === 'Todo' || filter === 'Artistas') {
      const cap = filter === 'Todo' ? 3 : localMatches.artists.length;
      localMatches.artists
        .slice(0, cap)
        .forEach((group) => out.push({ type: 'artist', key: `art:${group.key}`, group }));
    }
    if (filter === 'Todo' || filter === 'Álbumes') {
      const cap = filter === 'Todo' ? 4 : localMatches.albums.length;
      localMatches.albums.slice(0, cap).forEach((group) => out.push({ type: 'album', key: `alb:${group.key}`, group }));
    }
    if (filter === 'Todo' || filter === 'Listas') {
      const cap = filter === 'Todo' ? 2 : localMatches.lists.length;
      localMatches.lists.slice(0, cap).forEach((playlist) => {
        const count = playlist.trackIds.filter((id) => tracksMap[id] ?? remoteMap[id]).length;
        out.push({ type: 'playlist', key: `pl:${playlist.id}`, playlist, count });
      });
    }
    return out;
  }, [localQuery, filter, localMatches, tracksMap, remoteMap]);

  const localSuggestions = useMemo(() => {
    const typed = q.trim();
    if (!typed) return [];
    const f = fold(typed);
    const pool: string[] = [];
    const seen = new Set<string>([f]);
    const push = (val: string) => {
      const k = fold(val);
      if (!seen.has(k) && k.includes(f)) {
        seen.add(k);
        pool.push(val);
      }
    };
    for (const a of allArtists) {
      if (fold(a.title).startsWith(f)) push(a.title);
      if (pool.length >= 3) return pool;
    }
    for (const al of allAlbums) {
      if (fold(al.title).startsWith(f)) push(al.title);
      if (pool.length >= 3) return pool;
    }
    for (const t of allTracks) {
      if (fold(t.title).startsWith(f)) push(t.title);
      if (pool.length >= 3) return pool;
    }
    return pool.slice(0, 3);
  }, [q, allArtists, allAlbums, allTracks]);

  /* ───────── YouTube Music Search & Suggestions ───────── */
  useEffect(() => {
    const t = setTimeout(() => setYtQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const input = q.trim();
    if (scope !== 'youtube' || !input || !inputFocused) return;
    if (suggestionCache.has(input.toLowerCase())) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      ytSuggestions(input, ctrl.signal)
        .then((items) => {
          remember(suggestionCache, input.toLowerCase(), items);
          if (!ctrl.signal.aborted) setYtHintsState({ q: input, items });
        })
        .catch(() => {});
    }, 110);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, scope, inputFocused]);

  useEffect(() => {
    if (scope !== 'youtube' || !ytQuery) return;
    const key = ytQuery.toLowerCase();
    if (ytCache.has(key)) return;
    const ctrl = new AbortController();
    const parts: Partial<Record<UnifiedFilter, YtItem[]>> = {};
    let left = YT_KINDS.length;
    let songsDone = false;
    let failure: Error | undefined;

    const publish = () => {
      if (ctrl.signal.aborted || !songsDone) return;
      const done = left === 0;
      const hasAny = Object.values(parts).some((arr) => (arr?.length ?? 0) > 0);
      const next: YtFound = {
        query: ytQuery,
        byFilter: { ...parts },
        pending: !done,
        error: done && !hasAny && failure ? friendlyError(failure) : undefined,
      };
      if (done && !failure) remember(ytCache, key, next);
      setYtFound(next);
    };

    for (const k of YT_KINDS) {
      const req: Promise<YtItem[]> =
        k.kind === 'songs' ? ytSearchSongs(ytQuery, ctrl.signal) : ytSearch(ytQuery, k.kind, ctrl.signal);
      req
        .then((items) => {
          parts[k.filter] = onlyKind(k.kind, items);
        })
        .catch((e: Error) => {
          failure = e;
        })
        .finally(() => {
          left -= 1;
          if (k.kind === 'songs') songsDone = true;
          publish();
        });
    }
    return () => ctrl.abort();
  }, [scope, ytQuery]);

  const ytData = (ytQuery ? ytCache.get(ytQuery.toLowerCase()) : undefined) ?? ytFound;
  const ytStale = !!ytQuery && ytData?.query.toLowerCase() !== ytQuery.toLowerCase();
  const ytBusy = scope === 'youtube' && !!ytQuery && (ytStale || !!ytData?.pending);

  const ytItems = useMemo<YtUnifiedItem[]>(() => {
    if (!ytQuery || !ytData) return [];
    const by = ytData.byFilter;
    const songs = ((by.Canciones ?? []) as YtSong[]).filter((s) => s.kind === 'song');
    const videos = ((by.Vídeos ?? []) as YtSong[]).filter((s) => s.kind === 'song');
    const artists = ((by.Artistas ?? []) as YtCollection[]).filter((c) => c.kind === 'collection');
    const albums = ((by.Álbumes ?? []) as YtCollection[]).filter((c) => c.kind === 'collection');
    const lists = ((by.Listas ?? []) as YtCollection[]).filter((c) => c.kind === 'collection');

    if (filter === 'Canciones') {
      return songs.map((song, index) => ({
        type: 'song',
        key: `yts:${song.videoId}:${index}`,
        song,
        pool: songs,
        index,
      }));
    }
    if (filter === 'Vídeos') {
      return videos.map((song, index) => ({
        type: 'song',
        key: `ytv:${song.videoId}:${index}`,
        song,
        pool: videos,
        index,
      }));
    }
    if (filter === 'Artistas') {
      return artists.map((item, i) => ({ type: 'collection', key: `yta:${item.browseId}:${i}`, item }));
    }
    if (filter === 'Álbumes') {
      return albums.map((item, i) => ({ type: 'collection', key: `ytal:${item.browseId}:${i}`, item }));
    }
    if (filter === 'Listas') {
      return lists.map((item, i) => ({ type: 'collection', key: `ytl:${item.browseId}:${i}`, item }));
    }

    // Songs first: that is what people search for; albums and artists after.
    const out: YtUnifiedItem[] = [];
    songs
      .slice(0, 14)
      .forEach((song, index) =>
        out.push({ type: 'song', key: `yts:${song.videoId}:${index}`, song, pool: songs, index }),
      );
    artists.slice(0, 2).forEach((item, i) => out.push({ type: 'collection', key: `yta:${item.browseId}:${i}`, item }));
    albums.slice(0, 3).forEach((item, i) => out.push({ type: 'collection', key: `ytal:${item.browseId}:${i}`, item }));
    videos
      .slice(0, 3)
      .forEach((song, index) =>
        out.push({ type: 'song', key: `ytv:${song.videoId}:${index}`, song, pool: videos, index }),
      );
    lists.slice(0, 3).forEach((item, i) => out.push({ type: 'collection', key: `ytl:${item.browseId}:${i}`, item }));
    return out;
  }, [ytQuery, ytData, filter]);

  const typed = q.trim();
  const activeSuggestions = useMemo(() => {
    if (!inputFocused || !typed) return [];
    if (scope === 'local') return localSuggestions;
    const raw = suggestionCache.get(typed.toLowerCase()) ?? (ytHintsState?.q === typed ? ytHintsState.items : []);
    return raw.filter((x) => x.toLowerCase() !== typed.toLowerCase()).slice(0, 3);
  }, [inputFocused, typed, scope, localSuggestions, ytHintsState]);

  const commitSearch = useCallback((value: string) => {
    const clean = value.trim();
    if (!clean) return;
    tap('select');
    Keyboard.dismiss();
    setInputFocused(false);
    setQ(clean);
    setYtQuery(clean);
    saveRecentQuery(clean);
    bumpRecent((n) => n + 1);
  }, []);

  const filters = scope === 'youtube' ? YT_FILTERS : LOCAL_FILTERS;

  const suggestionsHeader = activeSuggestions.length ? (
    <View style={styles.suggestionsBlock}>
      {activeSuggestions.map((s) => (
        <Pressable
          key={s}
          onPress={() => commitSearch(s)}
          style={({ pressed }) => [styles.suggestionRow, pressed && { backgroundColor: colors.surface2 }]}
          accessibilityRole="button"
          accessibilityLabel={`Buscar ${s}`}
        >
          <Icon name="magnify" size={20} color={colors.text} />
          <SuggestionText suggestion={s} typed={typed} />
          <Pressable
            hitSlop={10}
            onPress={(e) => {
              e.stopPropagation();
              tap('select');
              setQ(s);
              inputRef.current?.focus();
            }}
            accessibilityRole="button"
            accessibilityLabel={`Completar ${s}`}
          >
            <Icon name="arrow-top-left" size={18} color={colors.textMute} />
          </Pressable>
        </Pressable>
      ))}
    </View>
  ) : null;

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 8 }]}>
      <View style={[styles.capsule, glassEdge]}>
        {asTab ? (
          <View style={styles.capsuleIconBtn}>
            <Icon name="magnify" size={22} color={colors.textDim} />
          </View>
        ) : (
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            hitSlop={8}
            style={styles.capsuleIconBtn}
            accessibilityRole="button"
            accessibilityLabel="Atrás"
          >
            <Icon name="arrow-left" size={22} color={colors.text} />
          </Pressable>
        )}

        <TextInput
          ref={inputRef}
          autoFocus={!params.q && !asTab}
          value={q}
          onChangeText={(val) => {
            setQ(val);
            if (!inputFocused) setInputFocused(true);
          }}
          onFocus={() => setInputFocused(true)}
          onSubmitEditing={() => commitSearch(q)}
          placeholder={scope === 'youtube' ? 'Artistas, canciones, álbumes…' : 'Buscar en tu biblioteca local…'}
          placeholderTextColor={colors.textMute}
          style={styles.input}
          returnKeyType="search"
          autoCorrect={false}
        />

        {ytBusy ? <ActivityIndicator size="small" color={colors.accent} style={{ marginRight: 4 }} /> : null}

        {q.length > 0 ? (
          <Pressable
            onPress={() => {
              tap('select');
              setQ('');
              setYtQuery('');
              inputRef.current?.focus();
            }}
            hitSlop={8}
            style={styles.capsuleIconBtn}
            accessibilityRole="button"
            accessibilityLabel="Borrar búsqueda"
          >
            <Icon name="close" size={20} color={colors.textDim} />
          </Pressable>
        ) : null}
      </View>

      {/* Apple Music–style Scope Tabs: YOUTUBE MUSIC | TU BIBLIOTECA */}
      <View style={styles.scopeTabs} accessibilityRole="tablist">
        <Pressable
          onPress={() => switchScope('youtube')}
          style={styles.scopeTab}
          accessibilityRole="tab"
          accessibilityState={{ selected: scope === 'youtube' }}
        >
          <Txt style={[styles.scopeTabLabel, { color: scope === 'youtube' ? colors.accent : colors.textDim }]}>
            YOUTUBE MUSIC
          </Txt>
        </Pressable>
        <Pressable
          onPress={() => switchScope('local')}
          style={styles.scopeTab}
          accessibilityRole="tab"
          accessibilityState={{ selected: scope === 'local' }}
        >
          <Txt style={[styles.scopeTabLabel, { color: scope === 'local' ? colors.accent : colors.textDim }]}>
            TU BIBLIOTECA
          </Txt>
        </Pressable>
        <Animated.View style={[styles.scopeIndicator, { backgroundColor: colors.accent }, indicatorStyle]} />
      </View>

      {typed.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.filterStrip}
          contentContainerStyle={styles.filterChips}
          keyboardShouldPersistTaps="handled"
        >
          {filters.map((f) => {
            const on = f === filter;
            return (
              <Pressable
                key={f}
                onPress={() => {
                  tap('select');
                  setFilter(f);
                }}
                style={[styles.filterChip, on && { backgroundColor: colors.accent }]}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
              >
                <Txt variant="bodyStrong" style={[{ fontSize: 13 }, on && { color: colors.onAccent }]}>
                  {f}
                </Txt>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {!typed ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: dockInset }}
        >
          {recentQueries.length > 0 ? (
            <View style={styles.idleSection}>
              <View style={styles.idleHead}>
                <Txt variant="title" style={{ fontSize: 19 }}>
                  Búsquedas recientes
                </Txt>
                <Pressable
                  hitSlop={8}
                  onPress={() => {
                    tap('select');
                    recentQueries.length = 0;
                    bumpRecent((n) => n + 1);
                  }}
                  accessibilityRole="button"
                >
                  <Txt variant="caption" style={{ color: colors.accent }}>
                    Borrar
                  </Txt>
                </Pressable>
              </View>
              {recentQueries.map((rq) => (
                <Pressable
                  key={rq}
                  onPress={() => commitSearch(rq)}
                  style={({ pressed }) => [styles.recentRow, pressed && { backgroundColor: colors.surface2 }]}
                  accessibilityRole="button"
                >
                  <Icon name="history" size={20} color={colors.textDim} />
                  <Txt variant="body" numberOfLines={1} style={{ flex: 1 }}>
                    {rq}
                  </Txt>
                  <Pressable
                    hitSlop={10}
                    onPress={(e) => {
                      e.stopPropagation();
                      const idx = recentQueries.indexOf(rq);
                      if (idx >= 0) recentQueries.splice(idx, 1);
                      bumpRecent((n) => n + 1);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Quitar ${rq}`}
                  >
                    <Icon name="close" size={17} color={colors.textMute} />
                  </Pressable>
                </Pressable>
              ))}
            </View>
          ) : null}

          {scope === 'local' && allArtists.length > 0 ? (
            <View style={styles.idleSection}>
              <View style={styles.idleHead}>
                <Txt variant="title" style={{ fontSize: 19 }}>
                  Tus artistas
                </Txt>
                <Pressable hitSlop={8} onPress={() => router.push('/groups/artists')} accessibilityRole="button">
                  <Txt variant="caption" style={{ color: colors.accent }}>
                    Ver todos
                  </Txt>
                </Pressable>
              </View>
              {allArtists.slice(0, 6).map((g) => (
                <LocalArtistResultRow key={g.key} group={g} onPress={() => openUnifiedArtist(g.title)} />
              ))}
            </View>
          ) : (
            <View style={styles.idlePrompt}>
              <Icon name={scope === 'youtube' ? 'youtube' : 'folder-music-outline'} size={40} color={colors.textMute} />
              <Txt variant="body" style={{ color: colors.textDim, textAlign: 'center' }}>
                {scope === 'youtube'
                  ? 'Busca canciones, artistas con vídeo y álbumes animados en YouTube Music.'
                  : 'Busca al instante entre las canciones, artistas, álbumes y listas de tu biblioteca local.'}
              </Txt>
            </View>
          )}
        </ScrollView>
      ) : scope === 'youtube' ? (
        <FlatList
          data={ytItems}
          keyExtractor={(it) => it.key}
          ListHeaderComponent={suggestionsHeader}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: dockInset }}
          renderItem={({ item }) =>
            item.type === 'collection' ? (
              <YtResultCollectionRow item={item.item} onSelect={() => saveRecentQuery(q)} />
            ) : (
              <YtResultSongRow
                song={item.song}
                onPress={() => {
                  saveRecentQuery(q);
                  playYt(item.pool, item.index);
                }}
              />
            )
          }
          ListEmptyComponent={
            ytBusy || !ytQuery ? (
              <ActivityIndicator style={{ marginTop: 48 }} color={colors.accent} />
            ) : (
              <View style={styles.emptyWrap}>
                <Txt variant="body" style={styles.emptyText}>
                  {ytData?.error ?? `Sin resultados en YouTube Music para “${typed}”.`}
                </Txt>
                {localItems.length > 0 ? (
                  <Pressable
                    onPress={() => switchScope('local')}
                    style={[styles.bridgeBtn, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
                    accessibilityRole="button"
                  >
                    <Icon name="folder-music-outline" size={18} color={colors.accent} />
                    <Txt variant="bodyStrong" style={{ color: colors.accent }}>
                      Ver {localItems.length} coincidencias en Tu biblioteca
                    </Txt>
                  </Pressable>
                ) : null}
              </View>
            )
          }
        />
      ) : (
        <FlatList
          data={localItems}
          keyExtractor={(it) => it.key}
          ListHeaderComponent={suggestionsHeader}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: dockInset }}
          renderItem={({ item }) => {
            if (item.type === 'artist') {
              return (
                <LocalArtistResultRow
                  group={item.group}
                  onPress={() => {
                    saveRecentQuery(q);
                    openUnifiedArtist(item.group.title);
                  }}
                />
              );
            }
            if (item.type === 'album') {
              return (
                <LocalAlbumResultRow
                  group={item.group}
                  onPress={() => {
                    saveRecentQuery(q);
                    router.push({
                      pathname: '/songs',
                      params: { filter: 'album', value: item.group.key, title: item.group.title },
                    });
                  }}
                />
              );
            }
            if (item.type === 'playlist') {
              return (
                <Pressable
                  onPress={() => {
                    saveRecentQuery(q);
                    router.push({
                      pathname: '/songs',
                      params: { filter: 'playlist', value: item.playlist.id, title: item.playlist.name },
                    });
                  }}
                  style={({ pressed }) => [styles.resultRow, pressed && { backgroundColor: colors.surface2 }]}
                  accessibilityRole="button"
                >
                  <PlaylistCover playlist={item.playlist} count={item.count} size={50} radius={8} />
                  <View style={styles.resultMeta}>
                    <Txt variant="bodyStrong" numberOfLines={1}>
                      {item.playlist.name}
                    </Txt>
                    <Txt variant="caption" numberOfLines={1}>
                      Lista · {item.count} {item.count === 1 ? 'canción' : 'canciones'}
                    </Txt>
                  </View>
                  <Icon name="chevron-right" size={22} color={colors.textMute} />
                </Pressable>
              );
            }
            const t = item.track;
            const isCurrent = t.id === nowId;
            return (
              <Pressable
                onPress={() => {
                  saveRecentQuery(q);
                  Player.playTracks(localSongIds, item.songIndex, { shuffle: false });
                }}
                onLongPress={() => openActions(t.id)}
                style={({ pressed }) => [styles.resultRow, pressed && { backgroundColor: colors.surface2 }]}
                accessibilityRole="button"
              >
                <View>
                  <Artwork uri={t.artwork} seed={t.album} size={50} radius={8} />
                  {isCurrent ? (
                    <View style={styles.playingOverlay}>
                      <PlayingBars playing={playing} />
                    </View>
                  ) : null}
                </View>
                <View style={styles.resultMeta}>
                  <Txt variant="bodyStrong" numberOfLines={1} style={isCurrent && { color: colors.accent }}>
                    {t.title}
                  </Txt>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <FormatBadge format={t.format} compact />
                    <Txt variant="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
                      Canción · {t.artist}
                    </Txt>
                  </View>
                </View>
                <Pressable
                  hitSlop={10}
                  onPress={() => openActions(t.id)}
                  style={styles.moreBtn}
                  accessibilityRole="button"
                  accessibilityLabel="Más opciones"
                >
                  <Icon name="dots-vertical" size={20} color={colors.textMute} />
                </Pressable>
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Txt variant="body" style={styles.emptyText}>
                Sin resultados en tu biblioteca para “{typed}”.
              </Txt>
              <Pressable
                onPress={() => switchScope('youtube')}
                style={[styles.bridgeBtn, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
                accessibilityRole="button"
              >
                <Icon name="youtube" size={18} color={colors.accent} />
                <Txt variant="bodyStrong" style={{ color: colors.accent }}>
                  Buscar “{typed}” en YouTube Music
                </Txt>
              </Pressable>
            </View>
          }
        />
      )}

      <BottomDock current="search" />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 48,
    marginHorizontal: 16,
    paddingHorizontal: 6,
    borderRadius: 24,
    backgroundColor: colors.surface2,
    gap: 4,
  },
  capsuleIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 16,
    height: 46,
    paddingVertical: 0,
  },
  scopeTabs: {
    flexDirection: 'row',
    marginTop: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    position: 'relative',
  },
  scopeTab: {
    flex: 1,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scopeTabLabel: {
    fontFamily: fonts.bold,
    fontSize: 12.5,
    letterSpacing: 0.9,
  },
  scopeIndicator: {
    position: 'absolute',
    left: 0,
    bottom: 0,
    height: 2.5,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  filterStrip: {
    flexGrow: 0,
    flexShrink: 0,
  },
  filterChips: {
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  filterChip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  suggestionsBlock: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    marginBottom: 4,
  },
  suggestionRow: {
    height: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  suggestionLabel: {
    flex: 1,
    fontSize: 16,
  },
  resultRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    paddingLeft: 16,
    paddingRight: 10,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  resultMeta: {
    flex: 1,
    gap: 2,
  },
  playingOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dlStatus: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoChip: {
    padding: 6,
    borderRadius: 999,
    backgroundColor: colors.accentSoft,
  },
  moreBtn: {
    padding: 6,
  },
  idleSection: {
    marginTop: 18,
  },
  idleHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  recentRow: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  idlePrompt: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 36,
    paddingVertical: 56,
  },
  emptyWrap: {
    alignItems: 'center',
    gap: 14,
    padding: 32,
  },
  emptyText: {
    color: colors.textDim,
    textAlign: 'center',
  },
  bridgeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 42,
    paddingHorizontal: 18,
    borderRadius: 21,
    borderWidth: 1,
  },
});
