/**
 * Inicio: accesos a Radio, Podcasts, Tu resumen y Música libre, what you were just listening to, then YouTube Music's feed made for
 * you (Para ti, moods and genres). New releases and charts live in Novedades;
 * your own files in Biblioteca.
 */
import { useMemo } from 'react';
import { FlatList, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Player } from '@/audio/engine';
import { DownloadsButton } from '@/components/DownloadsSheet';
import { ExploreTiles } from '@/components/ExploreTiles';
import { BottomDock, useDockInset } from '@/components/TabBar';
import { HelpButton, TourTarget } from '@/components/tour/Tour';
import { IconButton } from '@/components/ui/IconButton';
import { Txt } from '@/components/ui/Txt';
import { useLibrary } from '@/store/library';
import { useSettings } from '@/store/settings';
import { YouTubeHome } from '@/youtube/YouTubeHome';
import { colors, fonts, useAccent } from '@/theme';
import { RecentCard, SectionHead } from './biblioteca';

const LOGO = require('../../../assets/images/logo-mark.png');

export default function Inicio() {
  useAccent();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const dockInset = useDockInset();
  const tracks = useLibrary((s) => s.tracks);
  const remote = useLibrary((s) => s.remote);
  const plays = useLibrary((s) => s.plays);
  const showRecent = useSettings((s) => s.homeRecent);

  const recent = useMemo(
    () =>
      // Both libraries: your files and the YouTube songs you played.
      [...Object.values(tracks), ...Object.values(remote)]
        .filter((t) => plays[t.id])
        .sort((a, b) => plays[b.id].last - plays[a.id].last)
        .slice(0, 12),
    [tracks, remote, plays],
  );

  const recentShelf =
    showRecent && recent.length ? (
      <TourTarget id="home.recent" style={{ paddingBottom: 4 }}>
        <SectionHead
          title="Escuchado recientemente"
          action="Ver todo"
          onAction={() => router.push({ pathname: '/songs', params: { filter: 'recent', title: 'Recientes' } })}
        />
        <FlatList
          horizontal
          data={recent}
          keyExtractor={(t) => t.id}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.carousel}
          renderItem={({ item, index }) => (
            <RecentCard
              track={item}
              onPress={() =>
                Player.playTracks(
                  recent.map((t) => t.id),
                  index,
                )
              }
            />
          )}
        />
      </TourTarget>
    ) : null;

  const shelf = (
    <View>
      <SectionHead title="Explorar" />
      <TourTarget id="home.explore">
        <ExploreTiles />
      </TourTarget>
      {recentShelf}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 6 }}>
      <View style={[styles.header, { width: Math.min(width, 760) }]}>
        <Image source={LOGO} style={styles.logo} tintColor={colors.accent} contentFit="contain" />
        <Txt style={styles.wordmark} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
          QUARTZ
        </Txt>
        <View style={styles.headerIcons}>
          <DownloadsButton />
          <HelpButton tour="youtube" />
          <TourTarget id="home.settings">
            <IconButton icon="cog-outline" label="Ajustes" onPress={() => router.push('/settings')} />
          </TourTarget>
        </View>
      </View>
      <YouTubeHome embedded listHeader={shelf} extraPages={['FEmusic_moods_and_genres']} bottomInset={dockInset} />
      <BottomDock current="home" />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  logo: { width: 30, height: 36, flexShrink: 0 },
  wordmark: { flex: 1, minWidth: 0, fontFamily: fonts.brand, fontSize: 19, color: colors.text, letterSpacing: 2 },
  headerIcons: { flexDirection: 'row', alignItems: 'center', flexShrink: 0, marginRight: -6 },
  carousel: { gap: 12, paddingHorizontal: 16, paddingBottom: 8 },
});
