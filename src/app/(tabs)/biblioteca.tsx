import { useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { router, type Href } from 'expo-router';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Player } from '@/audio/engine';
import { importFiles, scanLibrary } from '@/library/scanner';
import { groupTracks, totalDuration, type Group } from '@/library/selectors';
import type { Track } from '@/library/types';
import { DownloadsButton } from '@/components/DownloadsSheet';
import { BottomDock, useDockInset } from '@/components/TabBar';
import { FavoritesCover } from '@/components/FavoritesCover';
import { HelpButton, TourTarget, useTourRef, useTourScroll } from '@/components/tour/Tour';
import { Artwork } from '@/components/ui/Artwork';
import { PlaylistCover } from '@/components/cassette/PlaylistCover';
import { HiResMark } from '@/components/ui/FormatBadge';
import { Icon, type IconName } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { Txt } from '@/components/ui/Txt';
import { useLibrary } from '@/store/library';
import { useScan } from '@/store/scan';
import { useUI } from '@/store/ui';
import { useSettings } from '@/store/settings';
import { openUnifiedArtist } from '@/lib/unifiedCatalog';
import { useAlbumMotion, useArtistMedia } from '@/media/motion';
import { useDedications } from '@/store/dedications';
import { colors, fonts, radius, useAccent, withAlpha } from '@/theme';

const LOGO = require('../../../assets/images/logo-mark.png');

type LibraryGroups = {
  hours: number;
  albums: number;
  artists: number;
  genres: number;
  folders: number;
  recentAlbums: Group[];
  featuredArtists: Group[];
  recentlyAdded: Track[];
};
let groupsKept: { of: Record<string, Track>; value: LibraryGroups } | null = null;

function libraryGroups(of: Record<string, Track>, tracks: Track[]): LibraryGroups {
  if (groupsKept?.of === of) return groupsKept.value;
  const albums = groupTracks(tracks, 'albums');
  const artistList = groupTracks(tracks, 'artists');
  const newest = (g: { tracks: Track[] }) => g.tracks.reduce((m, t) => Math.max(m, t.addedAt), 0);
  const value = {
    hours: totalDuration(tracks) / 3600,
    albums: albums.length,
    artists: artistList.length,
    genres: groupTracks(tracks, 'genres').length,
    folders: groupTracks(tracks, 'folders').length,
    recentAlbums: [...albums].sort((a, b) => newest(b) - newest(a)).slice(0, 12),
    featuredArtists: [...artistList].sort((a, b) => b.tracks.length - a.tracks.length).slice(0, 12),
    recentlyAdded: [...tracks].sort((a, b) => b.addedAt - a.addedAt).slice(0, 16),
  };
  groupsKept = { of, value };
  return value;
}

/** Biblioteca: the music on your phone, by album, artist, list and folder. */
export default function Biblioteca() {
  useAccent();
  const insets = useSafeAreaInsets();
  const dockInset = useDockInset();
  const { width } = useWindowDimensions();
  const tracksMap = useLibrary((s) => s.tracks);
  const remote = useLibrary((s) => s.remote);
  const favorites = useLibrary((s) => s.favorites);
  const playlists = useLibrary((s) => s.playlists);
  const homePlaylists = useSettings((s) => s.homePlaylists);
  const tourScroll = useTourScroll();
  const libraryRef = useTourRef('home.library');
  const scan = useScan();
  const showToast = useUI((s) => s.showToast);
  const dedicationsCount = useDedications((s) => s.items.length);
  const favCount = useMemo(
    () => Object.keys(favorites).filter((id) => tracksMap[id] ?? remote[id]).length,
    [favorites, tracksMap, remote],
  );

  const tracks = useMemo(() => Object.values(tracksMap), [tracksMap]);
  // Grouping the whole library is the expensive part: only when the songs change, not on every play.
  // Grouping the whole library is the expensive part: once per change of the songs,
  // and kept across visits (the tab bar remounts this screen).
  const groups = useMemo(() => libraryGroups(tracksMap, tracks), [tracksMap, tracks]);
  const data = groups;

  const onImport = async () => {
    const n = await importFiles();
    if (n) showToast(`${n} ${n === 1 ? 'archivo importado' : 'archivos importados'}`);
  };
  const shuffleAll = () => {
    const ids = tracks.map((t) => t.id);
    if (ids.length) Player.playTracks(ids, Math.floor(Math.random() * ids.length), { shuffle: true });
  };

  const maxW = Math.min(width, 760);
  const library: { icon: IconName; label: string; count: number; href: Href }[] = [
    {
      icon: 'music-note',
      label: 'Canciones',
      count: tracks.length,
      href: { pathname: '/songs', params: { filter: 'all', title: 'Canciones' } },
    },
    { icon: 'album', label: 'Álbumes', count: data.albums, href: '/groups/albums' },
    { icon: 'account-music', label: 'Artistas', count: data.artists, href: '/groups/artists' },
    { icon: 'playlist-music', label: 'Listas', count: playlists.length, href: '/playlists' },
    { icon: 'tag-outline', label: 'Géneros', count: data.genres, href: '/groups/genres' },
    { icon: 'folder-music', label: 'Carpetas', count: data.folders, href: '/groups/folders' },
  ];

  const headerBar = (
    <View style={styles.header}>
      <Txt variant="display" style={{ flex: 1 }} numberOfLines={1}>
        Biblioteca
      </Txt>
      <View style={styles.headerIcons}>
        <TourTarget id="lib.files" style={styles.headerIcons}>
          <IconButton icon="tray-arrow-down" label="Importar archivos" onPress={() => void onImport()} />
          <IconButton
            icon={scan.running ? 'progress-clock' : 'refresh'}
            label="Buscar música en el teléfono"
            onPress={() => void scanLibrary({ manual: true })}
          />
        </TourTarget>
        <TourTarget id="lib.downloads">
          <DownloadsButton />
        </TourTarget>
        <HelpButton tour="home" />
        <TourTarget id="home.settings">
          <IconButton icon="cog-outline" label="Ajustes" onPress={() => router.push('/settings')} />
        </TourTarget>
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        {...tourScroll}
        contentContainerStyle={{
          paddingTop: insets.top + 6,
          paddingBottom: dockInset,
          alignItems: 'center',
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={{ width: maxW }}>
          {headerBar}

          {tracks.length ? (
            <>
              {/* ── accesos rápidos ── */}
              <TourTarget id="lib.chips">
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  <Chip icon="shuffle-variant" label="Aleatorio" onPress={shuffleAll} strong />
                  <Chip
                    icon="history"
                    label="Recientes"
                    onPress={() =>
                      router.push({ pathname: '/songs', params: { filter: 'recent', title: 'Recientes' } })
                    }
                  />
                  <Chip
                    icon="fire"
                    label="Más escuchadas"
                    onPress={() =>
                      router.push({ pathname: '/songs', params: { filter: 'top', title: 'Más escuchadas' } })
                    }
                  />
                  <Chip
                    icon="email-heart-outline"
                    label={dedicationsCount > 0 ? `Dedicatorias · ${dedicationsCount}` : 'Dedicatorias'}
                    onPress={() => router.push('/dedications')}
                  />
                </ScrollView>
              </TourTarget>

              {/* ── recently added ── */}
              <SectionHead
                title="Agregadas recientemente"
                action="Ver todas"
                onAction={() =>
                  router.push({ pathname: '/songs', params: { filter: 'added', title: 'Agregadas recientemente' } })
                }
              />
              <FlatList
                horizontal
                data={data.recentlyAdded}
                keyExtractor={(t) => t.id}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.carousel}
                renderItem={({ item, index }) => (
                  <RecentCard
                    track={item}
                    onPress={() =>
                      Player.playTracks(
                        data.recentlyAdded.map((t) => t.id),
                        index,
                      )
                    }
                  />
                )}
              />

              {homePlaylists ? (
                <TourTarget id="home.playlists">
                  {/* ── playlists carousel ── */}
                  <SectionHead
                    title="Listas"
                    action={playlists.length ? 'Ver todas' : undefined}
                    onAction={() => router.push('/playlists')}
                  />
                  <FlatList
                    horizontal
                    data={playlists}
                    keyExtractor={(p) => p.id}
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.carousel}
                    ListHeaderComponent={
                      <View style={{ flexDirection: 'row', gap: 12 }}>
                        <Pressable
                          style={{ width: 138 }}
                          onPress={() =>
                            router.push({ pathname: '/songs', params: { filter: 'favorites', title: 'Favoritas' } })
                          }
                          accessibilityRole="button"
                          accessibilityLabel={`Favoritas, ${favCount} canciones, lista fijada`}
                        >
                          <FavoritesCover size={138} radius={radius.md} />
                          <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8 }}>
                            Favoritas
                          </Txt>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Icon name="pin" size={13} color={colors.accent} />
                            <Txt variant="caption" numberOfLines={1}>
                              {favCount} {favCount === 1 ? 'canción' : 'canciones'}
                            </Txt>
                          </View>
                        </Pressable>
                        <Pressable
                          style={{ width: 138 }}
                          onPress={() => useUI.getState().openNewPlaylist()}
                          accessibilityRole="button"
                          accessibilityLabel="Nueva lista"
                        >
                          <View style={styles.newList}>
                            <Icon name="plus" size={40} color={colors.accent} />
                          </View>
                          <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8 }}>
                            Nueva lista
                          </Txt>
                        </Pressable>
                        <Pressable
                          style={{ width: 138 }}
                          onPress={() => useUI.getState().openImport()}
                          accessibilityRole="button"
                          accessibilityLabel="Importar lista de otra app"
                        >
                          <View style={styles.newList}>
                            <Icon name="playlist-plus" size={40} color={colors.accent} />
                          </View>
                          <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8 }}>
                            Importar lista
                          </Txt>
                          <Txt variant="caption" numberOfLines={1}>
                            Spotify, Apple Music…
                          </Txt>
                        </Pressable>
                      </View>
                    }
                    renderItem={({ item }) => {
                      const count = item.trackIds.filter((id) => tracksMap[id] ?? remote[id]).length;
                      return (
                        <Pressable
                          style={{ width: 138 }}
                          onPress={() =>
                            router.push({
                              pathname: '/songs',
                              params: { filter: 'playlist', value: item.id, title: item.name },
                            })
                          }
                          accessibilityRole="button"
                          accessibilityLabel={`${item.name}, ${count} canciones`}
                        >
                          <PlaylistCover playlist={item} count={count} size={138} radius={radius.md} />
                          <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8 }}>
                            {item.name}
                          </Txt>
                          <Txt variant="caption" numberOfLines={1}>
                            {count} {count === 1 ? 'canción' : 'canciones'}
                          </Txt>
                        </Pressable>
                      );
                    }}
                  />
                </TourTarget>
              ) : null}

              {/* ── albums carousel ── */}
              <SectionHead title="Álbumes" action="Ver todos" onAction={() => router.push('/groups/albums')} />
              <FlatList
                horizontal
                data={data.recentAlbums}
                keyExtractor={(g) => g.key}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.carousel}
                renderItem={({ item }) => <HomeAlbumCard item={item} />}
              />

              {/* ── artists carousel ── */}
              {data.featuredArtists.length > 0 ? (
                <>
                  <SectionHead title="Artistas" action="Ver todos" onAction={() => router.push('/groups/artists')} />
                  <FlatList
                    horizontal
                    data={data.featuredArtists}
                    keyExtractor={(g) => g.key}
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.carousel}
                    renderItem={({ item }) => (
                      <HomeArtistCard
                        name={item.title}
                        subtitle={`${item.tracks.length} ${item.tracks.length === 1 ? 'canción' : 'canciones'}`}
                        fallbackArtwork={item.artwork}
                        onPress={() => openUnifiedArtist(item.title)}
                      />
                    )}
                  />
                </>
              ) : null}

              {/* ── library ── */}
              <SectionHead title="Biblioteca" />
              <View ref={libraryRef} collapsable={false} style={styles.listCard}>
                {library.map((row, i) => (
                  <Pressable
                    key={row.label}
                    onPress={() => router.push(row.href)}
                    style={({ pressed }) => [
                      styles.listRow,
                      i < library.length - 1 && styles.listDivider,
                      pressed && { backgroundColor: colors.surface2 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${row.label}, ${row.count}`}
                  >
                    <Icon name={row.icon} size={22} color={colors.accent} />
                    <Txt variant="bodyStrong" style={{ flex: 1 }}>
                      {row.label}
                    </Txt>
                    <Txt variant="mono">{row.count}</Txt>
                    <Icon name="chevron-right" size={20} color={colors.textMute} />
                  </Pressable>
                ))}
              </View>

              {scan.running ? (
                <View style={styles.scanRow}>
                  <ActivityIndicator color={colors.accent} size="small" />
                  <Txt variant="caption">
                    {scan.message ?? 'Actualizando'} {scan.total ? `${scan.done}/${scan.total}` : ''}
                  </Txt>
                </View>
              ) : null}

              <View style={styles.footer}>
                <Txt variant="mono" style={{ textAlign: 'center' }}>
                  {tracks.length} canciones · {data.hours.toFixed(1)} h
                </Txt>
              </View>
            </>
          ) : (
            <EmptyLibrary scanning={scan.running} message={scan.message} onImport={onImport} />
          )}
        </View>
      </ScrollView>
      <BottomDock current="library" />
    </View>
  );
}

/* ───────── pieces ───────── */

function HomeAlbumCard({ item }: { item: Group }) {
  const first = item.tracks[0];
  const motion = useAlbumMotion(first?.albumArtist ?? first?.artist, item.title);
  const hasMotion = !!(motion?.tall || motion?.square);
  const coverUri =
    item.artwork && !/i\.ytimg\.com/.test(item.artwork) ? item.artwork : (motion?.artwork ?? item.artwork);

  return (
    <Pressable
      style={{ width: 138 }}
      onPress={() =>
        router.push({
          pathname: '/songs',
          params: { filter: 'album', value: item.key, title: item.title },
        })
      }
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${item.subtitle}`}
    >
      <View>
        <Artwork uri={coverUri} seed={item.title} size={138} radius={radius.md} />
        {hasMotion ? (
          <View style={styles.motionPin}>
            <Icon name="motion-play-outline" size={13} color="#FFFFFF" />
          </View>
        ) : null}
        {item.hiRes ? (
          <View style={styles.hrPin}>
            <HiResMark size="sm" />
          </View>
        ) : null}
      </View>
      <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8 }}>
        {item.title}
      </Txt>
      <Txt variant="caption" numberOfLines={1}>
        {item.subtitle}
      </Txt>
    </Pressable>
  );
}

function HomeArtistCard({
  name,
  subtitle,
  fallbackArtwork,
  onPress,
}: {
  name: string;
  subtitle: string;
  fallbackArtwork?: string;
  onPress: () => void;
}) {
  const media = useArtistMedia(name, { background: true });
  const hasVideo = !!(media?.video || media?.wideVideo);
  return (
    <Pressable
      style={{ width: 108, alignItems: 'center' }}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${subtitle}`}
    >
      <View>
        <Artwork uri={media?.artwork ?? fallbackArtwork} seed={name} size={98} radius={49} />
        {hasVideo ? (
          <View style={styles.artistMotionBadge}>
            <Icon name="motion-play-outline" size={12} color="#FFFFFF" />
          </View>
        ) : null}
      </View>
      <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 8, fontSize: 14, textAlign: 'center' }}>
        {name}
      </Txt>
      <Txt variant="caption" numberOfLines={1} style={{ fontSize: 12, textAlign: 'center' }}>
        {subtitle}
      </Txt>
    </Pressable>
  );
}

export function RecentCard({ track, onPress }: { track: Track; onPress: () => void }) {
  return (
    <Pressable style={{ width: 112 }} onPress={onPress} accessibilityRole="button" accessibilityLabel={track.title}>
      <Artwork uri={track.artwork} seed={track.album} size={112} radius={radius.sm + 2} />
      <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 6, fontSize: 14 }}>
        {track.title}
      </Txt>
      <Txt variant="caption" numberOfLines={1} style={{ fontSize: 12 }}>
        {track.artist}
      </Txt>
    </Pressable>
  );
}

export function SectionHead({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={styles.sectionHead}>
      <Txt variant="title" style={{ fontSize: 20 }}>
        {title}
      </Txt>
      {action && onAction ? (
        <Pressable onPress={onAction} hitSlop={8} accessibilityRole="button">
          <Txt variant="caption" style={{ color: colors.accent }}>
            {action}
          </Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

function Chip({
  icon,
  label,
  onPress,
  tint,
  strong,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  tint?: string;
  strong?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        strong && { backgroundColor: colors.accent, borderColor: colors.accent },
        pressed && { opacity: 0.7 },
      ]}
      accessibilityRole="button"
    >
      <Icon name={icon} size={17} color={strong ? colors.onAccent : (tint ?? colors.accent)} />
      <Txt variant="bodyStrong" style={[{ fontSize: 14 }, strong && { color: colors.onAccent }]}>
        {label}
      </Txt>
    </Pressable>
  );
}

function EmptyLibrary({ scanning, message, onImport }: { scanning: boolean; message?: string; onImport: () => void }) {
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyLogo, { backgroundColor: withAlpha(colors.accent, 0.1) }]}>
        <Image source={LOGO} style={{ width: 64, height: 76 }} tintColor={colors.accent} contentFit="contain" />
      </View>
      <Txt variant="title" style={{ textAlign: 'center' }}>
        {scanning ? 'Buscando tu música…' : 'Tu biblioteca está vacía'}
      </Txt>
      <Txt variant="body" style={{ color: colors.textDim, textAlign: 'center' }}>
        {message ??
          (Platform.OS === 'ios'
            ? 'Importa archivos FLAC, ALAC, WAV, AIFF o MP3 desde Archivos, o cópialos a Quartz desde el Finder.'
            : 'Quartz lee la música de tu dispositivo. También puedes importar archivos FLAC, WAV, ALAC o MP3.')}
      </Txt>
      {scanning ? <ActivityIndicator color={colors.accent} /> : null}
      <View style={{ gap: 10, alignSelf: 'stretch', marginTop: 8 }}>
        <Pressable
          onPress={onImport}
          style={[styles.emptyBtn, { backgroundColor: colors.accent }]}
          accessibilityRole="button"
        >
          <Icon name="tray-arrow-down" size={20} color={colors.onAccent} />
          <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
            Importar archivos
          </Txt>
        </Pressable>
        <Pressable
          onPress={() => void scanLibrary({ manual: true })}
          style={[styles.emptyBtn, { borderWidth: 1, borderColor: colors.line }]}
          accessibilityRole="button"
        >
          <Icon name="refresh" size={20} />
          <Txt variant="bodyStrong">{Platform.OS === 'ios' ? 'Buscar de nuevo' : 'Escanear dispositivo'}</Txt>
        </Pressable>
        <Pressable
          onPress={() => router.push('/discover')}
          style={[styles.emptyBtn, { borderWidth: 1, borderColor: colors.line }]}
          accessibilityRole="button"
        >
          <Icon name="download-circle-outline" size={20} />
          <Txt variant="bodyStrong">Descargar música libre</Txt>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bigCards: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 },
  bigCard: {
    flex: 1,
    gap: 4,
    padding: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.surface2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  bigCardIcon: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, marginBottom: 14 },
  logo: { width: 30, height: 36, flexShrink: 0 },
  wordmark: { flex: 1, minWidth: 0, fontFamily: fonts.brand, fontSize: 19, color: colors.text, letterSpacing: 2 },
  headerIcons: { flexDirection: 'row', alignItems: 'center', flexShrink: 0, marginRight: -6 },

  chips: { gap: 8, paddingHorizontal: 16, paddingVertical: 16 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 19,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  sectionHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    paddingHorizontal: 16,
    marginTop: 10,
    marginBottom: 10,
  },
  carousel: { gap: 12, paddingHorizontal: 16, paddingBottom: 8 },
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
  tab: {
    flex: 1,
    height: 42,
    borderRadius: 21,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderColor: 'transparent',
    backgroundColor: colors.surface2,
  },
  newList: {
    width: 138,
    height: 138,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  hrPin: { position: 'absolute', right: 6, bottom: 6 },
  motionPin: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(15,15,20,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  artistMotionBadge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(15,15,20,0.72)',
    borderWidth: 1.5,
    borderColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listCard: {
    marginHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 14, height: 54, paddingHorizontal: 16 },
  listDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  scanRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16, paddingHorizontal: 16 },
  footer: { marginTop: 24, gap: 12, alignItems: 'center' },
  footerActions: { flexDirection: 'row', gap: 10 },
  footerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  empty: { alignItems: 'center', gap: 12, paddingVertical: 40, paddingHorizontal: 28 },
  emptyLogo: {
    width: 120,
    height: 120,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  emptyBtn: {
    height: 48,
    borderRadius: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
});
