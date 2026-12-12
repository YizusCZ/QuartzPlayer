import { useCallback, useMemo, useState } from 'react';
import { Dimensions, FlatList, Pressable, Share, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { useAnimatedScrollHandler, useSharedValue } from 'react-native-reanimated';
import { Player } from '@/audio/engine';
import {
  AlbumMotionHeader,
  ArtistCinematicHeader,
  AtmosphericWash,
  CircularTransport,
  FloatingHeroBar,
  HeroCircleIcon,
  useAtmosphericPalette,
  type FeaturedReleaseProps,
} from '@/components/CinematicHero';
import { PlaylistCover } from '@/components/cassette/PlaylistCover';
import { usePlaylistDownloadAction } from '@/components/PlaylistDownloadButton';
import { FavoritesCover } from '@/components/FavoritesCover';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { HelpButton, TourTarget, useTourRef } from '@/components/tour/Tour';
import { Artwork } from '@/components/ui/Artwork';
import { HiResMark } from '@/components/ui/FormatBadge';
import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Sheet, SheetItem, SheetTitle } from '@/components/ui/Sheet';
import { IndexedTrackRow, TRACK_ROW_HEIGHT, TrackRow } from '@/components/ui/TrackRow';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { openUnifiedArtist } from '@/lib/unifiedCatalog';
import { pick } from '@/lib/userMedia';
import { groupTracks, sortTracks, totalDuration, type Group, type SortKey } from '@/library/selectors';
import { formatTime, isHiRes, type Track } from '@/library/types';
import { albumMotionKey, useAlbumMotion, useArtistMedia } from '@/media/motion';
import { useLibrary } from '@/store/library';
import { useMedia } from '@/store/media';
import { currentTrackId, usePlayer } from '@/store/player';
import { useUI } from '@/store/ui';
import { colors, fonts, radius, useAccent } from '@/theme';

type Filter =
  'all' | 'hires' | 'favorites' | 'recent' | 'added' | 'top' | 'album' | 'artist' | 'genre' | 'folder' | 'playlist';

const NO_TRACKS: Track[] = [];
/** Like the album page: a large square cover, never wider than two thirds of the screen. */
const coverSize = Math.round(Math.min(240, Dimensions.get('window').width * 0.62));

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'title', label: 'Título' },
  { key: 'artist', label: 'Artista' },
  { key: 'album', label: 'Álbum' },
  { key: 'added', label: 'Recientes' },
  { key: 'quality', label: 'Calidad' },
];

export default function Songs() {
  useAccent();
  const {
    filter = 'all',
    value = '',
    title = 'Canciones',
  } = useLocalSearchParams<{ filter?: Filter; value?: string; title?: string }>();
  const tracksMap = useLibrary((s) => s.tracks);
  const remote = useLibrary((s) => s.remote);
  const favorites = useLibrary((s) => s.favorites);
  const plays = useLibrary((s) => s.plays);
  const playlist = useLibrary((s) => (filter === 'playlist' ? s.playlists.find((p) => p.id === value) : undefined));
  const motionCache = useMedia((s) => s.motion);
  const nowId = usePlayer(currentTrackId);
  const playing = usePlayer((s) => s.playing);
  const openActions = useUI((s) => s.openActions);
  const showToast = useUI((s) => s.showToast);
  const [sort, setSort] = useState<SortKey>(filter === 'hires' ? 'quality' : 'title');
  const [menuOpen, setMenuOpen] = useState(false);
  const [expandedTop, setExpandedTop] = useState(false);

  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.value = e.contentOffset.y;
  });

  const sortable =
    filter === 'all' || filter === 'hires' || filter === 'favorites' || filter === 'genre' || filter === 'folder';

  const list = useMemo(() => {
    const all = Object.values(tracksMap);
    switch (filter) {
      case 'hires':
        return sortTracks(
          all.filter((t) => isHiRes(t.format)),
          sort,
        );
      case 'favorites':
        return sortTracks(
          [...all, ...Object.values(remote)].filter((t) => favorites[t.id]),
          sort,
        );
      case 'recent':
        return [...all, ...Object.values(remote)]
          .filter((t) => plays[t.id])
          .sort((a, b) => plays[b.id].last - plays[a.id].last)
          .slice(0, 100);
      case 'added':
        return [...all].sort((a, b) => b.addedAt - a.addedAt).slice(0, 200);
      case 'top':
        return [...all, ...Object.values(remote)]
          .filter((t) => plays[t.id])
          .sort((a, b) => plays[b.id].count - plays[a.id].count)
          .slice(0, 100);
      case 'album':
      case 'artist':
      case 'genre':
      case 'folder': {
        const kind = ({ album: 'albums', artist: 'artists', genre: 'genres', folder: 'folders' } as const)[filter];
        const g = groupTracks(all, kind).find((x) => x.key === value);
        const tracks = g?.tracks ?? [];
        return sortable ? sortTracks(tracks, sort) : tracks;
      }
      case 'playlist':
        return (playlist?.trackIds ?? []).map((id) => tracksMap[id] ?? remote[id]).filter((t): t is Track => !!t);
      default:
        return sortTracks(all, sort);
    }
  }, [tracksMap, remote, favorites, plays, playlist, filter, value, sort, sortable]);

  const ids = useMemo(() => list.map((t) => t.id), [list]);
  // Lists and Favoritas get the album-page header: cover, name under it, round buttons.
  const isList = !!playlist || filter === 'favorites';
  const dlAction = usePlaylistDownloadAction(isList ? list : NO_TRACKS, playlist?.name ?? 'Favoritas');
  const nowPlayingHere = usePlayer((s) => s.playing && ids.includes(s.queue[s.index]));
  const play = useCallback((i: number) => Player.playTracks(ids, i, { shuffle: false }), [ids]);
  const playlistId = filter === 'playlist' ? playlist?.id : undefined;
  const more = useCallback(
    (index: number, id: string) => openActions(id, playlistId ? { playlistId, index } : undefined),
    [openActions, playlistId],
  );
  const addRef = useTourRef('playlist.add');

  const isAlbum = filter === 'album';
  const isArtist = filter === 'artist';
  const hasCinematicHero = (isAlbum || isArtist) && list.length > 0;

  const firstTrack = list[0];
  const primaryArtist = isArtist ? value || title : (firstTrack?.albumArtist ?? firstTrack?.artist ?? '');
  const albumTitle = isAlbum ? (firstTrack?.album ?? title) : '';
  const localCover = useMemo(() => list.find((x) => x.artwork)?.artwork, [list]);
  const customCover = useMemo(() => list.find((x) => x.customArtwork)?.customArtwork, [list]);

  const artistMedia = useArtistMedia(isArtist ? primaryArtist : undefined);
  const albumMotion = useAlbumMotion(isAlbum ? primaryArtist : undefined, isAlbum ? albumTitle : undefined, {
    customArtwork: customCover,
  });

  const heroImageUri = isArtist
    ? (artistMedia?.artwork ?? localCover)
    : (customCover ?? localCover ?? albumMotion?.artwork);
  const atmosphere = useAtmosphericPalette(hasCinematicHero ? heroImageUri : undefined);

  const isCollectionPlaying = useMemo(() => playing && !!nowId && ids.includes(nowId), [playing, nowId, ids]);

  const allFavorited = useMemo(() => ids.length > 0 && ids.every((id) => !!favorites[id]), [ids, favorites]);

  const toggleAllFavorites = () => {
    const lib = useLibrary.getState();
    for (const id of ids) {
      const cur = !!lib.favorites[id];
      if (allFavorited ? cur : !cur) lib.toggleFavorite(id);
    }
    showToast(allFavorited ? 'Quitado de favoritas' : 'Añadido a favoritas');
  };

  const handleHeroPlay = () => {
    if (!ids.length) return;
    if (isCollectionPlaying) {
      Player.toggle();
      return;
    }
    Player.playTracks(ids, 0, { shuffle: false });
  };

  const handleHeroShuffle = () => {
    if (!ids.length) return;
    Player.playTracks(ids, Math.floor(Math.random() * ids.length), { shuffle: true });
  };

  // Artist-specific derived data: albums & top tracks.
  const artistAlbums = useMemo<Group[]>(() => {
    if (!isArtist || !list.length) return [];
    const groups = groupTracks(list, 'albums');
    return [...groups].sort((a, b) => {
      const yearA = a.tracks[0]?.year ?? 0;
      const yearB = b.tracks[0]?.year ?? 0;
      if (yearB !== yearA) return yearB - yearA;
      const addedA = Math.max(...a.tracks.map((t) => t.addedAt));
      const addedB = Math.max(...b.tracks.map((t) => t.addedAt));
      return addedB - addedA;
    });
  }, [isArtist, list]);

  const artistTopTracks = useMemo<Track[]>(() => {
    if (!isArtist) return [];
    return [...list].sort((a, b) => (plays[b.id]?.count ?? 0) - (plays[a.id]?.count ?? 0));
  }, [isArtist, list, plays]);

  const featuredRelease = useMemo<FeaturedReleaseProps | undefined>(() => {
    if (!isArtist || !artistAlbums.length) return undefined;
    const latest = artistAlbums[0];
    const yr = latest.tracks[0]?.year;
    return {
      eyebrow: yr ? `${yr} · ÁLBUM EN BIBLIOTECA` : 'ÁLBUM DESTACADO',
      title: latest.title,
      subtitle: `${latest.tracks.length} ${latest.tracks.length === 1 ? 'canción' : 'canciones'}`,
      artwork: latest.artwork,
      hiRes: latest.hiRes,
      actionIcon: 'play',
      actionLabel: `Reproducir ${latest.title}`,
      onPress: () =>
        router.push({ pathname: '/songs', params: { filter: 'album', value: latest.key, title: latest.title } }),
      onAction: () =>
        Player.playTracks(
          latest.tracks.map((t) => t.id),
          0,
          { shuffle: false },
        ),
    };
  }, [isArtist, artistAlbums]);

  const bestFormat = useMemo(() => {
    if (!isAlbum || !list.length) return undefined;
    return list.reduce((a, b) =>
      (b.format.sampleRate ?? 0) * (b.format.bitDepth ?? 0) > (a.format.sampleRate ?? 0) * (a.format.bitDepth ?? 0)
        ? b
        : a,
    ).format;
  }, [isAlbum, list]);

  if (hasCinematicHero) {
    const pageTitle = isAlbum ? albumTitle : primaryArtist;
    const totalTime = formatTime(totalDuration(list));
    const visibleTop = expandedTop ? artistTopTracks : artistTopTracks.slice(0, 5);
    const topIds = artistTopTracks.map((t) => t.id);

    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <AtmosphericWash
          surface={atmosphere.surface}
          softMid={atmosphere.softMid}
          mid={atmosphere.mid}
          deep={atmosphere.deep}
        />

        <FloatingHeroBar
          title={pageTitle}
          tint={atmosphere.surface}
          scrollY={scrollY}
          collapseAt={isArtist ? 280 : 235}
          right={
            <>
              <HeroCircleIcon
                icon="share-variant-outline"
                label="Compartir"
                onPress={() =>
                  void Share.share({
                    message: isAlbum ? `${albumTitle} — ${primaryArtist}` : primaryArtist,
                  })
                }
              />
              <HeroCircleIcon icon="dots-vertical" label="Más opciones" onPress={() => setMenuOpen(true)} />
            </>
          }
        />

        {isAlbum ? (
          <Animated.FlatList
            data={list}
            onScroll={onScroll}
            scrollEventThrottle={16}
            keyExtractor={(t, i) => `${t.id}:${i}`}
            contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 72 }}
            ListHeaderComponent={
              <AlbumMotionHeader
                title={albumTitle}
                artist={primaryArtist}
                meta={[firstTrack?.year, firstTrack?.genre, `${list.length} canciones`].filter(Boolean).join(' · ')}
                artwork={localCover}
                customArtwork={customCover}
                format={bestFormat}
                surfaceColor={atmosphere.surface}
                scrollY={scrollY}
                playing={isCollectionPlaying}
                onArtistPress={primaryArtist ? () => openUnifiedArtist(primaryArtist) : undefined}
                onPlay={handleHeroPlay}
                onShuffle={handleHeroShuffle}
                secondary={{
                  icon: allFavorited ? 'star' : 'star-outline',
                  label: allFavorited ? 'Quitar álbum de favoritas' : 'Marcar álbum como favorito',
                  active: allFavorited,
                  onPress: toggleAllFavorites,
                }}
              />
            }
            ListFooterComponent={
              <View style={styles.albumFooter}>
                <Txt variant="caption" style={{ color: 'rgba(255,255,255,0.62)' }}>
                  {list.length} {list.length === 1 ? 'canción' : 'canciones'} · {totalTime}
                </Txt>
              </View>
            }
            renderItem={({ item, index }) => (
              <IndexedTrackRow
                track={item}
                index={index}
                numbered
                current={item.id === nowId}
                playing={item.id === nowId && playing}
                onPressAt={play}
                onMoreAt={more}
              />
            )}
          />
        ) : (
          <Animated.ScrollView
            onScroll={onScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 72 }}
          >
            <ArtistCinematicHeader
              name={primaryArtist}
              subtitle={`${artistAlbums.length} ${artistAlbums.length === 1 ? 'álbum' : 'álbumes'} · ${list.length} ${list.length === 1 ? 'canción' : 'canciones'}`}
              fallbackArtwork={localCover}
              surfaceColor={atmosphere.surface}
              scrollY={scrollY}
              playing={isCollectionPlaying}
              onPlay={handleHeroPlay}
              onShuffle={handleHeroShuffle}
              secondary={{
                icon: allFavorited ? 'star' : 'star-outline',
                label: allFavorited ? 'Quitar de favoritas' : 'Destacar todas sus canciones',
                active: allFavorited,
                onPress: toggleAllFavorites,
              }}
              featuredRelease={featuredRelease}
            />

            {/* Top canciones */}
            <Pressable
              onPress={artistTopTracks.length > 5 ? () => (tap('select'), setExpandedTop((v) => !v)) : undefined}
              style={styles.artistSectionHeader}
              accessibilityRole={artistTopTracks.length > 5 ? 'button' : 'header'}
            >
              <Txt style={styles.artistSectionTitle}>Top canciones</Txt>
              {artistTopTracks.length > 5 ? (
                <Icon name={expandedTop ? 'chevron-up' : 'chevron-right'} size={24} color="rgba(255,255,255,0.8)" />
              ) : null}
            </Pressable>

            {visibleTop.map((t, idx) => (
              <TrackRow
                key={t.id}
                track={{
                  ...t,
                  artist: [t.album, t.year].filter(Boolean).join(' · ') || t.artist,
                }}
                current={t.id === nowId}
                playing={t.id === nowId && playing}
                onPress={() => Player.playTracks(topIds, idx, { shuffle: false })}
                onMore={() => openActions(t.id)}
              />
            ))}

            {/* Álbumes del artista */}
            {artistAlbums.length > 0 ? (
              <View style={{ marginTop: 18 }}>
                <View style={styles.artistSectionHeader}>
                  <Txt style={styles.artistSectionTitle}>Álbumes</Txt>
                </View>
                <FlatList
                  horizontal
                  data={artistAlbums}
                  keyExtractor={(g) => g.key}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.albumCarousel}
                  renderItem={({ item: g }) => {
                    const mKey = albumMotionKey(primaryArtist, g.title);
                    const cachedArt = motionCache[mKey]?.art;
                    const hasMotion = !!(cachedArt?.tall || cachedArt?.square);
                    return (
                      <Pressable
                        style={{ width: 152 }}
                        onPress={() =>
                          router.push({
                            pathname: '/songs',
                            params: { filter: 'album', value: g.key, title: g.title },
                          })
                        }
                        accessibilityRole="button"
                        accessibilityLabel={`${g.title}, ${g.subtitle}`}
                      >
                        <View>
                          <Artwork uri={g.artwork ?? cachedArt?.artwork} seed={g.title} size={152} radius={radius.md} />
                          {hasMotion ? (
                            <View style={styles.motionBadge}>
                              <Icon name="motion-play-outline" size={13} color="#FFFFFF" />
                            </View>
                          ) : null}
                          {g.hiRes ? (
                            <View style={styles.hrCorner}>
                              <HiResMark size="sm" />
                            </View>
                          ) : null}
                        </View>
                        <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8, color: '#FFFFFF' }}>
                          {g.title}
                        </Txt>
                        <Txt variant="caption" numberOfLines={1} style={{ color: 'rgba(255,255,255,0.7)' }}>
                          {[g.tracks[0]?.year, `${g.tracks.length} canc.`].filter(Boolean).join(' · ')}
                        </Txt>
                      </Pressable>
                    );
                  }}
                />
              </View>
            ) : null}

            {/* Explore more on YouTube Music */}
            <Pressable
              onPress={() => {
                tap('select');
                router.push({ pathname: '/search', params: { scope: 'youtube', q: primaryArtist } });
              }}
              style={styles.ytBridgeCard}
              accessibilityRole="button"
            >
              <Icon name="youtube" size={22} color={colors.accent} />
              <View style={{ flex: 1 }}>
                <Txt variant="bodyStrong" style={{ color: '#FFFFFF' }}>
                  Explorar {primaryArtist} en YouTube Music
                </Txt>
                <Txt variant="caption" style={{ color: 'rgba(255,255,255,0.68)' }}>
                  Discografía completa, vídeos y lanzamientos en streaming
                </Txt>
              </View>
              <Icon name="chevron-right" size={20} color="rgba(255,255,255,0.7)" />
            </Pressable>
          </Animated.ScrollView>
        )}

        <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
          <SheetTitle sub={`${list.length} canciones · ${totalTime}`}>{pageTitle}</SheetTitle>
          <SheetItem
            icon="skip-next"
            label="Reproducir a continuación"
            onPress={() => {
              setMenuOpen(false);
              for (let i = ids.length - 1; i >= 0; i--) Player.playNext(ids[i]);
              showToast('Se reproducirá a continuación');
            }}
          />
          <SheetItem
            icon="playlist-play"
            label="Añadir todo a la cola"
            onPress={() => {
              setMenuOpen(false);
              Player.enqueue(ids);
              showToast('Añadido a la cola');
            }}
          />
          <SheetItem
            icon="playlist-plus"
            label="Añadir a una lista…"
            onPress={() => {
              setMenuOpen(false);
              setTimeout(() => useUI.getState().pickPlaylist(ids), 260);
            }}
          />
          {isAlbum ? (
            <SheetItem
              icon="image-edit-outline"
              label="Cambiar portada del álbum…"
              onPress={() => {
                setMenuOpen(false);
                setTimeout(() => void pick({ kind: 'trackCover', ids, label: albumTitle }), 260);
              }}
            />
          ) : null}
          <SheetItem
            icon="youtube"
            label="Buscar en YouTube Music"
            onPress={() => {
              setMenuOpen(false);
              router.push({
                pathname: '/search',
                params: {
                  scope: 'youtube',
                  q: isAlbum ? `${albumTitle} ${primaryArtist}` : primaryArtist,
                },
              });
            }}
          />
        </Sheet>

        <MiniPlayer />
      </View>
    );
  }

  const header = (
    <View>
      {isList ? (
        <View style={styles.album}>
          <TourTarget id="playlist.cover">
            {playlist ? (
              <PlaylistCover
                playlist={playlist}
                count={list.length}
                duration={totalDuration(list)}
                size={coverSize}
                radius={radius.lg}
              />
            ) : (
              <FavoritesCover size={coverSize} radius={radius.lg} />
            )}
          </TourTarget>
          <Txt style={styles.listTitle} numberOfLines={2}>
            {playlist?.name ?? title}
          </Txt>
          <Txt variant="caption" style={{ textAlign: 'center' }}>
            {list.length} {list.length === 1 ? 'canción' : 'canciones'} · {formatTime(totalDuration(list))}
          </Txt>
          <View ref={addRef} collapsable={false} style={{ marginTop: 10 }}>
            <CircularTransport
              playing={nowPlayingHere}
              disabled={!ids.length}
              onPlay={() => (nowPlayingHere ? Player.toggle() : Player.playTracks(ids, 0, { shuffle: false }))}
              onShuffle={() => Player.playTracks(ids, Math.floor(Math.random() * ids.length), { shuffle: true })}
              leading={
                playlist
                  ? {
                      icon: 'playlist-plus',
                      label: 'Añadir canciones',
                      onPress: () => router.push({ pathname: '/pick-songs', params: { playlist: playlist.id } }),
                    }
                  : undefined
              }
              secondary={dlAction}
            />
          </View>
        </View>
      ) : (
        <View style={styles.playRow}>
          <Pressable
            style={[styles.playBtn, { backgroundColor: colors.accent }]}
            onPress={() => Player.playTracks(ids, 0, { shuffle: false })}
            disabled={!ids.length}
            accessibilityRole="button"
          >
            <Icon name="play" size={22} color={colors.onAccent} />
            <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
              Reproducir
            </Txt>
          </Pressable>
          <Pressable
            style={styles.playBtn}
            onPress={() => Player.playTracks(ids, Math.floor(Math.random() * ids.length), { shuffle: true })}
            disabled={!ids.length}
            accessibilityRole="button"
          >
            <Icon name="shuffle-variant" size={22} />
            <Txt variant="bodyStrong">Aleatorio</Txt>
          </Pressable>
        </View>
      )}
      {sortable ? (
        <View style={styles.sorts}>
          {SORTS.map((s) => (
            <Pressable
              key={s.key}
              onPress={() => setSort(s.key)}
              style={[styles.chip, sort === s.key && { backgroundColor: colors.accentSoft }]}
              accessibilityRole="button"
              accessibilityState={{ selected: sort === s.key }}
            >
              <Txt variant="caption" style={sort === s.key && { color: colors.accent }}>
                {s.label}
              </Txt>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader
        title={isList ? '' : title}
        subtitle={isList ? undefined : `${list.length} canciones · ${formatTime(totalDuration(list))}`}
        right={
          playlist ? (
            <>
              <HelpButton tour="playlist" />
              <TourTarget id="playlist.edit">
                <IconButton
                  icon="pencil-outline"
                  label="Editar lista"
                  onPress={() => router.push({ pathname: '/playlist-edit', params: { id: playlist.id } })}
                />
              </TourTarget>
            </>
          ) : (
            <IconButton
              icon="magnify"
              label="Buscar"
              onPress={() => router.push({ pathname: '/search', params: { scope: 'local' } })}
            />
          )
        }
      />
      <FlatList
        data={list}
        keyExtractor={(t, i) => `${t.id}:${i}`}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Txt variant="body" style={styles.empty}>
            {filter === 'favorites'
              ? 'Marca canciones con ♥ para verlas aquí.'
              : filter === 'playlist'
                ? 'Añade canciones desde el menú ⋮ de cualquier pista.'
                : 'No hay canciones aquí todavía.'}
          </Txt>
        }
        getItemLayout={
          !playlist ? (_, i) => ({ length: TRACK_ROW_HEIGHT, offset: TRACK_ROW_HEIGHT * i, index: i }) : undefined
        }
        renderItem={({ item, index }) => (
          <IndexedTrackRow
            track={item}
            index={index}
            current={item.id === nowId}
            playing={item.id === nowId && playing}
            onPressAt={play}
            onMoreAt={more}
          />
        )}
        contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
        initialNumToRender={16}
        windowSize={11}
      />
      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  playRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  playBtn: {
    flex: 1,
    height: 46,
    borderRadius: 23,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.surface2,
  },
  sorts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: colors.surface },
  empty: { color: colors.textDim, textAlign: 'center', padding: 32 },
  album: { alignItems: 'center', gap: 4, paddingTop: 8, paddingBottom: 12, paddingHorizontal: 24 },
  listTitle: {
    marginTop: 14,
    fontFamily: fonts.bold,
    fontSize: 26,
    lineHeight: 31,
    color: colors.text,
    textAlign: 'center',
  },
  addSongs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    paddingHorizontal: 16,
    borderRadius: 19,
    marginTop: 6,
    backgroundColor: colors.accentSoft,
  },
  albumFooter: {
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 8,
    alignItems: 'center',
  },
  artistSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
  },
  artistSectionTitle: {
    fontFamily: fonts.bold,
    fontSize: 21,
    color: '#FFFFFF',
  },
  albumCarousel: {
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 8,
  },
  motionBadge: {
    position: 'absolute',
    top: 7,
    right: 7,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(15,15,20,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hrCorner: {
    position: 'absolute',
    right: 6,
    bottom: 6,
  },
  ytBridgeCard: {
    marginHorizontal: 16,
    marginTop: 22,
    padding: 14,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
});
