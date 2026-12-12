import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, Share, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useAudioTwins } from '@/youtube/twins';
import Animated, { useAnimatedScrollHandler, useSharedValue } from 'react-native-reanimated';
import { Player } from '@/audio/engine';
import {
  confirmDeleteDownloads,
  downloadYt,
  useYtDownloads,
  ytInLibrary,
  type YtDownloadItem,
} from '@/catalog/ytDownloads';
import {
  AlbumMotionHeader,
  ArtistCinematicHeader,
  AtmosphericWash,
  FloatingHeroBar,
  HeroCircleIcon,
  useAtmosphericPalette,
  type FeaturedReleaseProps,
} from '@/components/CinematicHero';
import { DownloadsButton } from '@/components/DownloadsSheet';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { Icon } from '@/components/ui/Icon';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Sheet, SheetItem, SheetTitle } from '@/components/ui/Sheet';
import { TrackRow } from '@/components/ui/TrackRow';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { friendlyError } from '@/lib/net';
import { localTracksForAlbum, localTracksForArtist, matchLocalTrack, openUnifiedArtist } from '@/lib/unifiedCatalog';
import { useAlbumMotion, useArtistMedia } from '@/media/motion';
import { useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { useUI } from '@/store/ui';
import { colors, fonts, useAccent } from '@/theme';
import { isSong, openCollection, playYt, SectionView, SongRow } from '@/youtube/components';
import { browse, search as ytSearch, toTrack, type YtCollection, type YtPage, type YtSong } from '@/youtube/music';

async function resolveAndBrowse(
  rawId: string,
  params: string | undefined,
  fallbackTitle: string | undefined,
  signal: AbortSignal,
): Promise<{ resolvedId: string; data: YtPage }> {
  if (rawId.startsWith('artist:')) {
    const artistName = rawId.slice(7).trim() || fallbackTitle || '';
    const hits = await ytSearch(artistName, 'artists', signal);
    const col =
      hits.find((x): x is YtCollection => x.kind === 'collection' && x.page === 'artist') ??
      hits.find((x): x is YtCollection => x.kind === 'collection');
    if (!col) throw new Error('No se encontró el artista en línea');
    return { resolvedId: col.browseId, data: await browse(col.browseId, col.params, signal) };
  }
  if (rawId.startsWith('album:')) {
    const [artistPart, albumPart] = rawId.slice(6).split('\u0000');
    const q = `${albumPart || fallbackTitle || ''} ${artistPart || params || ''}`.trim();
    const hits = await ytSearch(q, 'albums', signal);
    const col = hits.find((x): x is YtCollection => x.kind === 'collection');
    if (!col) throw new Error('No se encontró el álbum en línea');
    return { resolvedId: col.browseId, data: await browse(col.browseId, col.params, signal) };
  }
  return { resolvedId: rawId, data: await browse(rawId, params || undefined, signal) };
}

function useDownloadBatch(songs: YtSong[], tracksMap: Record<string, any>, albumTitle?: string) {
  const items = useYtDownloads((s) => s.items);
  const downloaded = useYtDownloads((s) => s.downloaded);
  const showToast = useUI((s) => s.showToast);

  const status = useMemo(() => {
    let done = 0;
    let busy = 0;
    for (const s of songs) {
      const state = items[s.videoId];
      const inLib = !!(downloaded[s.videoId] || ytInLibrary(s.videoId) || matchLocalTrack(tracksMap, s));
      if (inLib || state?.status === 'done') {
        done++;
      } else if (state?.status === 'downloading' || state?.status === 'resolving' || state?.status === 'queued') {
        busy++;
      }
    }
    return { done, busy, total: songs.length };
  }, [songs, items, downloaded, tracksMap]);

  const allDone = status.done === status.total && status.total > 0;
  const isBusy = status.busy > 0;

  const trigger = () => {
    if (!songs.length || isBusy) return;
    if (allDone) {
      const saved = songs.filter((s) => !!ytInLibrary(s.videoId)).map((s) => s.videoId);
      if (!saved.length) {
        showToast('Ya están disponibles en tu dispositivo');
        return;
      }
      tap('select');
      confirmDeleteDownloads(saved, {
        title:
          saved.length === 1 ? (songs.find((s) => s.videoId === saved[0])?.title ?? '') : (albumTitle ?? 'esta lista'),
        artwork: songs[0]?.thumbnail,
      });
      return;
    }

    tap('medium');
    const toDownload: YtDownloadItem[] = songs
      .filter((s) => !ytInLibrary(s.videoId) && !matchLocalTrack(tracksMap, s) && items[s.videoId]?.status !== 'done')
      .map((s) => ({
        videoId: s.videoId,
        title: s.title,
        artist: s.artist,
        album: s.album || albumTitle,
        thumbnail: s.thumbnail,
        duration: s.duration,
      }));

    if (toDownload.length) {
      downloadYt(toDownload);
      showToast('Guardando para escucha sin conexión…');
    }
  };

  return { status, allDone, isBusy, trigger };
}

/** Guarda una lista o un álbum de YouTube Music como lista de tu biblioteca. */
function SaveListPill({ saved, onPress }: { saved: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={[styles.dlBtn, saved && styles.dlBtnDone]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={saved ? 'Actualizar la lista guardada' : 'Guardar en tu biblioteca'}
    >
      <Icon
        name={saved ? 'bookmark-check' : 'bookmark-plus-outline'}
        size={18}
        color={saved ? colors.accent : '#FFFFFF'}
      />
      <Txt variant="bodyStrong" style={[styles.dlBtnText, saved && { color: colors.accent }]}>
        {saved ? 'En tu biblioteca · actualizar' : 'Guardar en tu biblioteca'}
      </Txt>
    </Pressable>
  );
}

/** Unified Artist, Album, Playlist or Mood/Genre page (seamlessly fusing cloud & local tracks). */
export default function YtBrowse() {
  useAccent();
  const { browseId, params, title, kind } = useLocalSearchParams<{
    browseId: string;
    params?: string;
    title?: string;
    kind?: 'artist' | 'album' | 'playlist' | 'other';
  }>();
  const [page, setPage] = useState<{ id: string; resolvedId?: string; data?: YtPage; error?: string } | null>(null);
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const expandedTop = expandedFor === browseId;
  const [menuOpen, setMenuOpen] = useState(false);
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.value = e.contentOffset.y;
  });

  useEffect(() => {
    const ctrl = new AbortController();
    resolveAndBrowse(browseId, params, title, ctrl.signal)
      .then(({ resolvedId, data }) => setPage({ id: browseId, resolvedId, data }))
      .catch((e: Error) => !ctrl.signal.aborted && setPage({ id: browseId, error: friendlyError(e) }));
    return () => ctrl.abort();
  }, [browseId, params, title]);

  const tracksMap = useLibrary((s) => s.tracks);
  const openActions = useUI((s) => s.openActions);
  const showToast = useUI((s) => s.showToast);

  const data = page?.id === browseId ? page.data : undefined;
  const header = data?.header;
  const pageTitle = header?.title || title || 'Música';

  const pageKind: 'artist' | 'album' | 'playlist' | 'other' = useMemo(() => {
    if (
      kind === 'artist' ||
      browseId.startsWith('artist:') ||
      header?.pageType === 'artist' ||
      /^(UC|MPLAUC)/.test(browseId)
    ) {
      return 'artist';
    }
    if (
      kind === 'album' ||
      browseId.startsWith('album:') ||
      header?.pageType === 'album' ||
      /^(MPREb_|OLAK5uy_)/.test(browseId)
    ) {
      return 'album';
    }
    if (kind === 'playlist' || /^VL/.test(browseId)) return 'playlist';
    return header?.thumbnail ? 'playlist' : 'other';
  }, [kind, header, browseId]);

  const isArtist = pageKind === 'artist';
  const isAlbum = pageKind === 'album';
  const hasCinematicHero = isArtist || isAlbum || (pageKind === 'playlist' && !!header?.thumbnail);

  const main = useMemo(() => data?.sections.find((s) => s.items.filter(isSong).length >= 1), [data]);
  const baseSongs = useMemo(() => {
    const raw = (main?.items.filter(isSong) ?? []) as YtSong[];
    const fallbackAlbum = isAlbum ? header?.title : undefined;
    const fallbackArtist = isArtist ? pageTitle : header?.artist || header?.subtitle?.split(' · ')?.[0];
    const fallbackCover = isAlbum ? header?.thumbnail : undefined;
    return raw.map((s) => {
      return {
        ...s,
        album: (s.album && s.album !== s.title ? s.album : fallbackAlbum) || undefined,
        artist: s.artist || fallbackArtist || 'Artista desconocido',
        thumbnail: s.thumbnail || fallbackCover,
      };
    });
  }, [main, header, isAlbum, isArtist, pageTitle]);
  // Álbumes, listas, mixes y artistas: cada videoclip se cambia por la canción en audio.
  const songs = useAudioTwins(baseSongs);

  const rest = useMemo(() => data?.sections.filter((s) => s !== main) ?? [], [data, main]);

  const albumArtist = useMemo(() => {
    if (header?.artist) return header.artist;
    if (browseId.startsWith('album:')) return browseId.slice(6).split('\u0000')[0] || params;
    return songs[0]?.artist || header?.subtitle?.split(' · ')?.[0];
  }, [header, browseId, params, songs]);

  // Local tracks on this device belonging to the same artist or album (for offline fallback & unified access).
  const localOwned = useMemo(() => {
    if (isArtist) return localTracksForArtist(tracksMap, pageTitle);
    if (isAlbum) return localTracksForAlbum(tracksMap, pageTitle, albumArtist);
    return [];
  }, [tracksMap, isArtist, isAlbum, pageTitle, albumArtist]);

  // Local songs that weren't already listed in `songs` (e.g. bonus/imported tracks on the phone).
  const extraLocalTracks = useMemo(() => {
    if (!localOwned.length) return [];
    if (!songs.length) return localOwned;
    const matchedIds = new Set(songs.map((s) => matchLocalTrack(tracksMap, s)?.id).filter(Boolean));
    return localOwned.filter((t) => !matchedIds.has(t.id));
  }, [localOwned, songs, tracksMap]);

  const artistMedia = useArtistMedia(isArtist ? pageTitle : undefined);
  const albumMotion = useAlbumMotion(isAlbum ? albumArtist : undefined, isAlbum ? pageTitle : undefined);
  const localCover = useMemo(() => localOwned.find((t) => t.artwork)?.artwork, [localOwned]);

  const heroImageUri = isArtist
    ? (artistMedia?.artwork ?? header?.thumbnail ?? localCover ?? songs[0]?.thumbnail)
    : (header?.thumbnail ?? albumMotion?.artwork ?? localCover ?? songs[0]?.thumbnail);

  const atmosphere = useAtmosphericPalette(hasCinematicHero ? heroImageUri : undefined);

  const nowId = usePlayer(currentTrackId);
  const playerPlaying = usePlayer((s) => s.playing);

  const isCollectionPlaying = useMemo(() => {
    if (!playerPlaying || !nowId) return false;
    if (songs.some((s) => `yt:${s.videoId}` === nowId)) return true;
    return localOwned.some((t) => t.id === nowId);
  }, [playerPlaying, nowId, songs, localOwned]);

  const dl = useDownloadBatch(songs, tracksMap, isAlbum ? pageTitle : undefined);

  let featuredRelease: FeaturedReleaseProps | undefined;
  if (isArtist && data) {
    for (const sec of data.sections) {
      const col = sec.items.find(
        (it): it is YtCollection =>
          it.kind === 'collection' && (it.page === 'album' || /álbum|ep|sencillo|single/i.test(it.subtitle)),
      );
      if (col) {
        featuredRelease = {
          eyebrow: sec.title ? sec.title.toUpperCase() : 'LANZAMIENTO DESTACADO',
          title: col.title,
          subtitle: col.subtitle || pageTitle,
          artwork: col.thumbnail,
          actionIcon: 'chevron-right',
          actionLabel: `Abrir ${col.title}`,
          onPress: () => openCollection(col),
        };
        break;
      }
    }
  }

  const hasPlayable = songs.length > 0 || localOwned.length > 0;

  const handlePlay = () => {
    if (!hasPlayable) return;
    if (isCollectionPlaying) {
      Player.toggle();
      return;
    }
    if (songs.length) playYt(songs, 0, false);
    else
      Player.playTracks(
        localOwned.map((t) => t.id),
        0,
        { shuffle: false },
      );
  };

  const handleShuffle = () => {
    if (!hasPlayable) return;
    if (songs.length) playYt(songs, Math.floor(Math.random() * songs.length), true);
    else
      Player.playTracks(
        localOwned.map((t) => t.id),
        Math.floor(Math.random() * localOwned.length),
        { shuffle: true },
      );
  };

  const handleShare = () => {
    const shareId = page?.resolvedId ?? browseId;
    const url = shareId.includes(':')
      ? pageTitle
      : isArtist
        ? `https://music.youtube.com/channel/${shareId}`
        : `https://music.youtube.com/browse/${shareId}`;
    void Share.share({ message: `${pageTitle} — ${url}` });
  };

  const enqueueAll = (next = false) => {
    if (songs.length) {
      const tracks = songs.map((s) => matchLocalTrack(tracksMap, s) ?? toTrack(s));
      useLibrary.getState().addRemote(tracks.filter((t) => t.source === 'youtube'));
      if (next) {
        for (let i = tracks.length - 1; i >= 0; i--) Player.playNext(tracks[i].id);
        showToast('Se reproducirá a continuación');
      } else {
        Player.enqueue(tracks.map((t) => t.id));
        showToast('Añadido a la cola');
      }
    } else if (localOwned.length) {
      const ids = localOwned.map((t) => t.id);
      if (next) for (let i = ids.length - 1; i >= 0; i--) Player.playNext(ids[i]);
      else Player.enqueue(ids);
      showToast(next ? 'Se reproducirá a continuación' : 'Añadido a la cola');
    }
  };

  const listSourceId = page?.resolvedId ?? browseId;
  const savedList = useLibrary((s) => s.playlists.some((p) => p.sourceId === listSourceId));
  /** Listas de la comunidad, mixes y álbumes: quedan como una lista más de tu biblioteca. */
  const saveToLibrary = () => {
    if (!songs.length) return;
    tap('select');
    const tracks = songs.map((s) => matchLocalTrack(tracksMap, s) ?? toTrack(s));
    useLibrary.getState().addRemote(tracks.filter((t) => t.source === 'youtube'));
    useLibrary.getState().saveRemotePlaylist(
      listSourceId,
      pageTitle,
      tracks.map((t) => t.id),
      header?.thumbnail,
    );
    showToast(savedList ? 'Lista actualizada en tu biblioteca' : 'Guardada en tu biblioteca');
  };

  const addAllToPlaylist = () => {
    if (songs.length) {
      const tracks = songs.map((s) => matchLocalTrack(tracksMap, s) ?? toTrack(s));
      useLibrary.getState().addRemote(tracks.filter((t) => t.source === 'youtube'));
      useUI.getState().pickPlaylist(tracks.map((t) => t.id));
    } else if (localOwned.length) {
      useUI.getState().pickPlaylist(localOwned.map((t) => t.id));
    }
  };

  if (!hasCinematicHero && data) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title={pageTitle} right={<DownloadsButton />} />
        <Animated.FlatList
          data={data.sections}
          keyExtractor={(s, i) => `${s.title}${i}`}
          renderItem={({ item }) => <SectionView section={item} />}
          contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
        />
        <MiniPlayer />
      </View>
    );
  }

  const visibleTopSongs = isArtist && !expandedTop ? songs.slice(0, 5) : songs;
  const offlineFallback = !data && !!page?.error && localOwned.length > 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {hasCinematicHero ? (
        <AtmosphericWash
          surface={atmosphere.surface}
          softMid={atmosphere.softMid}
          mid={atmosphere.mid}
          deep={atmosphere.deep}
        />
      ) : null}

      <FloatingHeroBar
        title={pageTitle}
        tint={atmosphere.surface}
        scrollY={scrollY}
        collapseAt={isArtist ? 280 : 240}
        right={
          <>
            <DownloadsButton />
            <HeroCircleIcon icon="share-variant-outline" label="Compartir" onPress={handleShare} />
            {hasPlayable ? (
              <HeroCircleIcon icon="dots-vertical" label="Más opciones" onPress={() => setMenuOpen(true)} />
            ) : null}
          </>
        }
      />

      {!data && !offlineFallback ? (
        <View style={styles.center}>
          {page?.error ? (
            <Txt variant="body" style={{ color: colors.textDim, textAlign: 'center' }}>
              {page.error}
            </Txt>
          ) : (
            <ActivityIndicator color={colors.accent} />
          )}
        </View>
      ) : (
        <Animated.FlatList
          data={rest}
          onScroll={onScroll}
          scrollEventThrottle={16}
          keyExtractor={(s, i) => `${s.title}${i}`}
          renderItem={({ item }) => <SectionView section={item} />}
          contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 72 }}
          ListHeaderComponent={
            <View>
              {isArtist ? (
                <ArtistCinematicHeader
                  name={pageTitle}
                  subtitle={
                    header?.subtitle ??
                    (localOwned.length ? `${localOwned.length} canciones en tu dispositivo` : undefined)
                  }
                  fallbackArtwork={header?.thumbnail ?? localCover ?? songs[0]?.thumbnail}
                  surfaceColor={atmosphere.surface}
                  scrollY={scrollY}
                  playing={isCollectionPlaying}
                  disabled={!hasPlayable}
                  onPlay={handlePlay}
                  onShuffle={handleShuffle}
                  secondary={
                    songs.length
                      ? {
                          icon: dl.allDone ? 'delete-outline' : 'download',
                          label: dl.allDone ? 'Borrar las descargas' : 'Guardar canciones principales',
                          active: dl.allDone,
                          busy: dl.isBusy,
                          onPress: dl.trigger,
                        }
                      : undefined
                  }
                  featuredRelease={featuredRelease}
                />
              ) : (
                <AlbumMotionHeader
                  title={pageTitle}
                  artist={albumArtist}
                  meta={header?.subtitle}
                  artwork={header?.thumbnail ?? localCover ?? songs[0]?.thumbnail}
                  surfaceColor={atmosphere.surface}
                  scrollY={scrollY}
                  playing={isCollectionPlaying}
                  disabled={!hasPlayable}
                  onArtistPress={albumArtist ? () => openUnifiedArtist(albumArtist, header?.artistBrowseId) : undefined}
                  onPlay={handlePlay}
                  onShuffle={handleShuffle}
                  secondary={
                    songs.length
                      ? {
                          icon: dl.allDone ? 'delete-outline' : 'download',
                          label: dl.allDone ? 'Eliminar descargas' : 'Guardar sin conexión',
                          active: dl.allDone,
                          busy: dl.isBusy,
                          onPress: dl.trigger,
                        }
                      : undefined
                  }
                  extra={
                    songs.length > 0 && (isAlbum || pageKind === 'playlist') ? (
                      <SaveListPill saved={savedList} onPress={saveToLibrary} />
                    ) : null
                  }
                />
              )}

              {songs.length ? (
                <View style={styles.songsBlock}>
                  {isArtist ? (
                    <Pressable
                      onPress={
                        songs.length > 5
                          ? () => (tap('select'), setExpandedFor((cur) => (cur === browseId ? null : browseId)))
                          : undefined
                      }
                      style={styles.topSongsHeader}
                      accessibilityRole={songs.length > 5 ? 'button' : 'header'}
                    >
                      <Txt style={styles.sectionTitle}>{main?.title || 'Top canciones'}</Txt>
                      {songs.length > 5 ? (
                        <Icon
                          name={expandedTop ? 'chevron-up' : 'chevron-right'}
                          size={24}
                          color="rgba(255,255,255,0.8)"
                        />
                      ) : null}
                    </Pressable>
                  ) : null}

                  {visibleTopSongs.map((s, i) => (
                    <SongRow
                      key={s.videoId + i}
                      song={s}
                      index={isAlbum ? i : undefined}
                      onPress={() => playYt(songs, i)}
                      onWatch={
                        s.video
                          ? () => {
                              playYt(songs, i);
                              router.push({ pathname: '/player', params: { mode: 'video' } });
                            }
                          : undefined
                      }
                    />
                  ))}
                </View>
              ) : null}

              {/* Seamless local tracks shelf when user owns additional tracks on device (or when offline) */}
              {extraLocalTracks.length > 0 ? (
                <View style={styles.songsBlock}>
                  <View style={styles.topSongsHeader}>
                    <Txt style={styles.sectionTitle}>{songs.length ? 'En tu dispositivo' : 'Canciones'}</Txt>
                  </View>
                  {extraLocalTracks.slice(0, expandedTop || !songs.length ? 100 : 6).map((tr, idx) => (
                    <TrackRow
                      key={tr.id}
                      track={tr}
                      numbered={isAlbum && !songs.length}
                      current={tr.id === nowId}
                      playing={tr.id === nowId && playerPlaying}
                      onPress={() =>
                        Player.playTracks(
                          extraLocalTracks.map((x) => x.id),
                          idx,
                          { shuffle: false },
                        )
                      }
                      onMore={() => openActions(tr.id)}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            hasPlayable ? null : (
              <Txt variant="body" style={{ color: 'rgba(255,255,255,0.7)', textAlign: 'center', padding: 32 }}>
                Esta página no tiene canciones disponibles.
              </Txt>
            )
          }
        />
      )}

      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
        <SheetTitle sub={header?.subtitle ?? pageTitle}>{pageTitle}</SheetTitle>
        <SheetItem
          icon="skip-next"
          label="Reproducir a continuación"
          onPress={() => {
            setMenuOpen(false);
            enqueueAll(true);
          }}
        />
        <SheetItem
          icon="playlist-play"
          label="Añadir todo a la cola"
          onPress={() => {
            setMenuOpen(false);
            enqueueAll(false);
          }}
        />
        {songs.length ? (
          <SheetItem
            icon={savedList ? 'bookmark-check' : 'bookmark-plus-outline'}
            label={savedList ? 'Actualizar en tu biblioteca' : 'Guardar en tu biblioteca'}
            onPress={() => {
              setMenuOpen(false);
              saveToLibrary();
            }}
          />
        ) : null}
        <SheetItem
          icon="playlist-plus"
          label="Añadir a una lista…"
          onPress={() => {
            setMenuOpen(false);
            setTimeout(addAllToPlaylist, 260);
          }}
        />
        {songs.length ? (
          <SheetItem
            icon={dl.allDone ? 'check-circle' : 'download'}
            label={dl.allDone ? 'Quitar descargas del dispositivo' : 'Guardar todo sin conexión'}
            onPress={() => {
              setMenuOpen(false);
              setTimeout(dl.trigger, 260);
            }}
          />
        ) : null}
      </Sheet>

      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  songsBlock: {
    marginTop: 4,
  },
  topSongsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 4,
  },
  sectionTitle: {
    fontFamily: fonts.bold,
    fontSize: 21,
    color: '#FFFFFF',
  },
  dlBtn: {
    marginHorizontal: 16,
    height: 42,
    borderRadius: 21,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  dlBtnDone: {
    borderColor: colors.accentSoft,
    backgroundColor: 'rgba(20,20,24,0.46)',
  },
  dlBtnBusy: {
    borderColor: colors.accent,
  },
  dlBtnText: {
    fontSize: 14,
    color: '#FFFFFF',
  },
});
