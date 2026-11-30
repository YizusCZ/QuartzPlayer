import { memo, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Player } from '@/audio/engine';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { Artwork } from '@/components/ui/Artwork';
import { HiResMark } from '@/components/ui/FormatBadge';
import { Icon, type IconName } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { openUnifiedArtist } from '@/lib/unifiedCatalog';
import { groupTracks, type Group, type GroupKind } from '@/library/selectors';
import { useAlbumMotion, useArtistMedia } from '@/media/motion';
import { useLibrary } from '@/store/library';
import { colors, radius, useAccent } from '@/theme';

const META: Record<GroupKind, { title: string; filter: string; icon: IconName }> = {
  albums: { title: 'Álbumes', filter: 'album', icon: 'album' },
  artists: { title: 'Artistas', filter: 'artist', icon: 'account-music' },
  genres: { title: 'Géneros', filter: 'genre', icon: 'tag-outline' },
  folders: { title: 'Carpetas', filter: 'folder', icon: 'folder-music' },
};

const AlbumGridCard = memo(function AlbumGridCard({
  item,
  size,
  onPress,
}: {
  item: Group;
  size: number;
  onPress: () => void;
}) {
  const first = item.tracks[0];
  const artist = first?.albumArtist ?? first?.artist;
  const customCover = item.tracks.find((t) => t.customArtwork)?.customArtwork;
  const motion = useAlbumMotion(artist, item.title, {
    customArtwork: customCover,
    background: true,
  });
  const hasMotion = !!(motion?.tall || motion?.square);
  // Prefer custom cover first, then true 1:1 high-res Apple cover when local art is a low-res YouTube frame.
  const cover =
    customCover ??
    (item.artwork && !/i\.ytimg\.com/.test(item.artwork) ? item.artwork : undefined) ??
    motion?.artwork ??
    item.artwork;
  const side = Math.floor(size);

  return (
    <Pressable
      onPress={onPress}
      onLongPress={() => {
        tap('medium');
        Player.playTracks(
          item.tracks.map((t) => t.id),
          0,
          { shuffle: false },
        );
      }}
      style={({ pressed }) => [{ width: side }, pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] }]}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${item.subtitle}`}
    >
      <View style={[styles.coverShadow, { width: side, height: side }]}>
        <Artwork uri={cover} fallbackUri={item.artwork} seed={item.title} size={side} radius={radius.md} />
        {hasMotion ? (
          <View style={styles.motionPill}>
            <Icon name="motion-play-outline" size={13} color="#FFFFFF" />
          </View>
        ) : null}
        {item.hiRes ? (
          <View style={styles.hr}>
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
});

const ArtistGridCard = memo(function ArtistGridCard({
  item,
  size,
  onPress,
}: {
  item: Group;
  size: number;
  onPress: () => void;
}) {
  const media = useArtistMedia(item.title, { background: true });
  const portrait = media?.artwork ?? item.artwork;
  const hasVideo = !!(media?.video || media?.wideVideo);
  const avatarSize = Math.round(size * 0.88);

  return (
    <Pressable
      onPress={onPress}
      onLongPress={() => {
        tap('medium');
        Player.playTracks(
          item.tracks.map((t) => t.id),
          0,
          { shuffle: true },
        );
      }}
      style={({ pressed }) => [
        { width: size, alignItems: 'center' },
        pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
      ]}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${item.subtitle}`}
    >
      <View style={[styles.artistAvatarWrap, { width: avatarSize, height: avatarSize, borderRadius: avatarSize / 2 }]}>
        <Artwork uri={portrait} seed={item.title} size={avatarSize} radius={avatarSize / 2} />
        {hasVideo ? (
          <View style={styles.artistMotionDot}>
            <Icon name="motion-play-outline" size={13} color="#FFFFFF" />
          </View>
        ) : null}
      </View>
      <Txt variant="bodyStrong" numberOfLines={1} style={{ marginTop: 10, textAlign: 'center' }}>
        {item.title}
      </Txt>
      <Txt variant="caption" numberOfLines={1} style={{ textAlign: 'center' }}>
        {item.subtitle}
      </Txt>
    </Pressable>
  );
});

const ArtistRowItem = memo(function ArtistRowItem({ item, onPress }: { item: Group; onPress: () => void }) {
  const media = useArtistMedia(item.title, { background: true });
  const portrait = media?.artwork ?? item.artwork;
  const hasVideo = !!(media?.video || media?.wideVideo);

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
      accessibilityRole="button"
    >
      <View>
        <Artwork uri={portrait} seed={item.title} size={52} radius={26} />
        {hasVideo ? (
          <View style={styles.rowMotionDot}>
            <Icon name="motion-play-outline" size={10} color="#FFFFFF" />
          </View>
        ) : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong" numberOfLines={1}>
          {item.title}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          {item.subtitle}
        </Txt>
      </View>
      {item.hiRes ? <HiResMark size="sm" /> : null}
      <Icon name="chevron-right" color={colors.textMute} />
    </Pressable>
  );
});

export default function Groups() {
  useAccent();
  const { kind = 'albums' } = useLocalSearchParams<{ kind: GroupKind }>();
  const meta = META[kind] ?? META.albums;
  const tracksMap = useLibrary((s) => s.tracks);
  const groups = useMemo(() => groupTracks(Object.values(tracksMap), kind), [tracksMap, kind]);
  const { width } = useWindowDimensions();
  const [artistGrid, setArtistGrid] = useState(true);

  const open = (g: Group) => {
    if (kind === 'artists') {
      openUnifiedArtist(g.title);
      return;
    }
    router.push({ pathname: '/songs', params: { filter: meta.filter, value: g.key, title: g.title } });
  };

  const searchBtn = (
    <IconButton icon="magnify" label="Buscar" onPress={() => router.push('/search')} />
  );

  if (kind === 'albums') {
    const cols = Math.max(2, Math.floor(width / 176));
    const size = Math.floor((width - 16 * 2 - 14 * (cols - 1)) / cols);
    return (
      <View style={styles.screen}>
        <ScreenHeader title={meta.title} subtitle={`${groups.length}`} right={searchBtn} />
        <FlatList
          key={`albums-${cols}`}
          data={groups}
          numColumns={cols}
          keyExtractor={(g) => g.key}
          columnWrapperStyle={{ gap: 14, paddingHorizontal: 16 }}
          contentContainerStyle={{ gap: 20, paddingTop: 16, paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
          renderItem={({ item }) => <AlbumGridCard item={item} size={size} onPress={() => open(item)} />}
        />
        <MiniPlayer />
      </View>
    );
  }

  if (kind === 'artists') {
    const cols = Math.max(2, Math.floor(width / 165));
    const size = (width - 16 * 2 - 14 * (cols - 1)) / cols;
    return (
      <View style={styles.screen}>
        <ScreenHeader
          title={meta.title}
          subtitle={`${groups.length}`}
          right={
            <>
              <IconButton
                icon={artistGrid ? 'format-list-bulleted' : 'view-grid-outline'}
                label={artistGrid ? 'Ver como lista' : 'Ver como cuadrícula'}
                onPress={() => {
                  tap('select');
                  setArtistGrid((v) => !v);
                }}
              />
              {searchBtn}
            </>
          }
        />
        {artistGrid ? (
          <FlatList
            key={`artists-grid-${cols}`}
            data={groups}
            numColumns={cols}
            keyExtractor={(g) => g.key}
            columnWrapperStyle={{ gap: 14, paddingHorizontal: 16 }}
            contentContainerStyle={{ gap: 22, paddingTop: 18, paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
            renderItem={({ item }) => <ArtistGridCard item={item} size={size} onPress={() => open(item)} />}
          />
        ) : (
          <FlatList
            key="artists-list"
            data={groups}
            keyExtractor={(g) => g.key}
            contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
            getItemLayout={(_, i) => ({ length: 70, offset: 70 * i, index: i })}
            renderItem={({ item }) => <ArtistRowItem item={item} onPress={() => open(item)} />}
          />
        )}
        <MiniPlayer />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title={meta.title} subtitle={`${groups.length}`} right={searchBtn} />
      <FlatList
        data={groups}
        keyExtractor={(g) => g.key}
        contentContainerStyle={{ paddingBottom: MINI_PLAYER_HEIGHT + 60 }}
        getItemLayout={(_, i) => ({ length: 68, offset: 68 * i, index: i })}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => open(item)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
            accessibilityRole="button"
          >
            <View style={styles.iconBox}>
              <Icon name={meta.icon} size={24} color={colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="bodyStrong" numberOfLines={1}>
                {item.title}
              </Txt>
              <Txt variant="caption" numberOfLines={1}>
                {kind === 'folders' ? item.key : item.subtitle}
              </Txt>
            </View>
            {item.hiRes ? <HiResMark size="sm" /> : null}
            <Icon name="chevron-right" color={colors.textMute} />
          </Pressable>
        )}
      />
      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  coverShadow: {
    borderRadius: radius.md,
    shadowColor: '#000',
    shadowOpacity: 0.24,
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 12,
    elevation: 5,
  },
  motionPill: {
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
  hr: { position: 'absolute', right: 6, bottom: 6 },
  artistAvatarWrap: {
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 14,
    elevation: 6,
    backgroundColor: colors.surface2,
  },
  artistMotionDot: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(15,15,20,0.72)',
    borderWidth: 1.5,
    borderColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowMotionDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(15,15,20,0.8)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: { height: 70, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16 },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: 10,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
