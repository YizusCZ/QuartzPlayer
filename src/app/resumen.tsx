import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { makeImageFromView } from '@shopify/react-native-skia';
import { Image } from 'expo-image';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Player } from '@/audio/engine';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { Artwork } from '@/components/ui/Artwork';
import { Icon } from '@/components/ui/Icon';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import type { Track } from '@/library/types';
import { trackById, useLibrary } from '@/store/library';
import { monthKey, useListening } from '@/store/listening';
import { useUI } from '@/store/ui';
import { colors, fonts, radius, useAccent } from '@/theme';

type Period = 'month' | 'year' | 'all';
const PERIODS: { id: Period; label: string }[] = [
  { id: 'month', label: 'Este mes' },
  { id: 'year', label: 'Este año' },
  { id: 'all', label: 'Siempre' },
];

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

type Summary = {
  title: string;
  plays: number;
  minutes: number;
  songs: number;
  topTracks: { track: Track; count: number }[];
  topArtists: { name: string; count: number; artwork?: string }[];
  topGenre?: string;
  hour?: number;
};

const primaryArtist = (a: string) => a.split(/\s*(?:,|&| feat\.?| ft\.?| x )\s*/i)[0]?.trim() || a;

function summarize(
  period: Period,
  plays: Record<string, number>,
  seconds: number | null,
  hours: Record<number, number>,
): Summary {
  const lib = useLibrary.getState();
  const now = new Date();
  const title =
    period === 'month'
      ? `${MONTHS[now.getMonth()]} ${now.getFullYear()}`
      : period === 'year'
        ? `${now.getFullYear()}`
        : 'desde siempre';
  const tracks: { track: Track; count: number }[] = [];
  const artists = new Map<string, { count: number; artwork?: string }>();
  const genres = new Map<string, number>();
  let total = 0;
  let secs = 0;
  for (const [id, count] of Object.entries(plays)) {
    const t = trackById(lib, id);
    if (!t || t.stream?.kind === 'radio') continue;
    total += count;
    secs += (t.duration || 180) * count;
    tracks.push({ track: t, count });
    const name = primaryArtist(t.artist);
    if (name && !/desconocido|youtube/i.test(name)) {
      const a = artists.get(name) ?? { count: 0, artwork: t.artwork };
      a.count += count;
      artists.set(name, a);
    }
    if (t.genre && t.genre !== 'Podcast') genres.set(t.genre, (genres.get(t.genre) ?? 0) + count);
  }
  tracks.sort((a, b) => b.count - a.count);
  const topHour = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
  return {
    title,
    plays: total,
    minutes: Math.round((seconds ?? secs) / 60),
    songs: tracks.length,
    topTracks: tracks.slice(0, 5),
    topArtists: [...artists.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 5)
      .map(([name, a]) => ({ name, ...a })),
    topGenre: [...genres.entries()].sort((a, b) => b[1] - a[1])[0]?.[0],
    hour: topHour ? Number(topHour[0]) : undefined,
  };
}

function hourLabel(h: number): string {
  if (h < 6) return 'de madrugada';
  if (h < 12) return 'por la mañana';
  if (h < 19) return 'por la tarde';
  return 'por la noche';
}

export default function Resumen() {
  useAccent();
  const [period, setPeriod] = useState<Period>('month');
  const months = useListening((s) => s.months);
  const allPlays = useLibrary((s) => s.plays);
  const card = useRef<View>(null);
  const [busy, setBusy] = useState(false);

  const summary = useMemo(() => {
    if (period === 'all') {
      const plays = Object.fromEntries(Object.entries(allPlays).map(([id, p]) => [id, p.count]));
      const hours: Record<number, number> = {};
      for (const m of Object.values(months))
        for (const [h, c] of Object.entries(m.hours)) hours[Number(h)] = (hours[Number(h)] ?? 0) + c;
      return summarize('all', plays, null, hours);
    }
    const prefix = period === 'month' ? monthKey() : `${new Date().getFullYear()}-`;
    const plays: Record<string, number> = {};
    const hours: Record<number, number> = {};
    let seconds = 0;
    for (const [key, m] of Object.entries(months)) {
      if (!key.startsWith(prefix)) continue;
      seconds += m.seconds;
      for (const [id, c] of Object.entries(m.plays)) plays[id] = (plays[id] ?? 0) + c;
      for (const [h, c] of Object.entries(m.hours)) hours[Number(h)] = (hours[Number(h)] ?? 0) + c;
    }
    return summarize(period, plays, seconds, hours);
  }, [period, months, allPlays]);

  const share = async () => {
    setBusy(true);
    try {
      const image = await makeImageFromView(card);
      if (!image) throw new Error('sin imagen');
      const file = new File(Paths.cache, `quartz-resumen-${Date.now().toString(36)}.png`);
      file.write(image.encodeToBytes());
      await Sharing.shareAsync(file.uri, { mimeType: 'image/png', dialogTitle: 'Compartir mi resumen' });
    } catch {
      useUI.getState().showToast('No se pudo crear la imagen');
    } finally {
      setBusy(false);
    }
  };

  const empty = summary.plays === 0;
  const top = summary.topTracks[0]?.track;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Tu resumen" subtitle="Lo que más has escuchado" />
      <View style={styles.tabs}>
        {PERIODS.map((p) => (
          <Pressable
            key={p.id}
            onPress={() => (tap('select'), setPeriod(p.id))}
            style={[styles.tab, period === p.id && { backgroundColor: colors.accentSoft }]}
            accessibilityRole="tab"
            accessibilityState={{ selected: period === p.id }}
          >
            <Txt variant="caption" style={period === p.id && { color: colors.accent }}>
              {p.label}
            </Txt>
          </Pressable>
        ))}
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: MINI_PLAYER_HEIGHT + 60 }}>
        {empty ? (
          <View style={styles.empty}>
            <Icon name="chart-box-outline" size={44} color={colors.textMute} />
            <Txt variant="heading">Aún no hay suficiente música</Txt>
            <Txt variant="caption" style={{ textAlign: 'center' }}>
              {period === 'all'
                ? 'Escucha algunas canciones y aquí aparecerán tus favoritas.'
                : 'El resumen por mes y por año cuenta desde que actualizaste Quartz. Mira “Siempre” para todo tu historial.'}
            </Txt>
          </View>
        ) : (
          <>
            <View ref={card} collapsable={false} style={styles.card}>
              {top?.artwork ? (
                <Image
                  source={{ uri: top.artwork }}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  blurRadius={18}
                />
              ) : null}
              <View style={styles.cardShade} />
              <Txt style={styles.overline}>QUARTZ · {summary.title.toUpperCase()}</Txt>
              <View style={styles.bigRow}>
                <View style={{ flex: 1 }}>
                  <Txt style={styles.big}>{summary.minutes.toLocaleString()}</Txt>
                  <Txt style={styles.bigLabel}>minutos escuchados</Txt>
                </View>
                <View style={{ flex: 1 }}>
                  <Txt style={styles.big}>{summary.songs.toLocaleString()}</Txt>
                  <Txt style={styles.bigLabel}>canciones distintas</Txt>
                </View>
              </View>
              <Txt style={styles.section}>TUS CANCIONES</Txt>
              {summary.topTracks.map((t, i) => (
                <View key={t.track.id} style={styles.line}>
                  <Txt style={styles.rank}>{i + 1}</Txt>
                  <Artwork uri={t.track.artwork} seed={t.track.album} size={40} radius={6} />
                  <View style={{ flex: 1 }}>
                    <Txt style={styles.lineTitle} numberOfLines={1}>
                      {t.track.title}
                    </Txt>
                    <Txt style={styles.lineSub} numberOfLines={1}>
                      {t.track.artist} · {t.count} {t.count === 1 ? 'vez' : 'veces'}
                    </Txt>
                  </View>
                </View>
              ))}
              {summary.topArtists.length ? (
                <>
                  <Txt style={styles.section}>TUS ARTISTAS</Txt>
                  <Txt style={styles.artists}>
                    {summary.topArtists.map((a, i) => `${i + 1}. ${a.name}`).join('   ')}
                  </Txt>
                </>
              ) : null}
              <Txt style={styles.foot}>
                {[
                  summary.topGenre ? `Género: ${summary.topGenre}` : '',
                  summary.hour != null ? `Escuchas más ${hourLabel(summary.hour)}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Txt>
            </View>

            <Pressable
              onPress={() => void share()}
              disabled={busy}
              style={[styles.shareBtn, { backgroundColor: colors.accent }]}
              accessibilityRole="button"
            >
              {busy ? (
                <ActivityIndicator color={colors.onAccent} />
              ) : (
                <>
                  <Icon name="share-variant" size={18} color={colors.onAccent} />
                  <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                    Compartir mi resumen
                  </Txt>
                </>
              )}
            </Pressable>
            <Pressable
              onPress={() => (tap('select'), Player.playTracks(summary.topTracks.map((t) => t.track.id)))}
              style={[styles.shareBtn, { backgroundColor: colors.surface2 }]}
              accessibilityRole="button"
            >
              <Icon name="play" size={18} color={colors.text} />
              <Txt variant="bodyStrong">Escuchar tu top</Txt>
            </Pressable>
          </>
        )}
      </ScrollView>
      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 6, paddingHorizontal: 16, paddingBottom: 4 },
  tab: {
    paddingHorizontal: 14,
    height: 32,
    borderRadius: 16,
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  empty: { alignItems: 'center', gap: 10, padding: 32 },
  card: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    padding: 20,
    gap: 10,
    backgroundColor: '#141416',
  },
  cardShade: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(8,8,10,0.78)' },
  overline: { fontFamily: fonts.condensed, fontSize: 12, letterSpacing: 1.6, color: 'rgba(255,255,255,0.7)' },
  bigRow: { flexDirection: 'row', gap: 12, marginTop: 4 },
  big: { fontFamily: fonts.bold, fontSize: 40, color: '#FFFFFF', letterSpacing: -1 },
  bigLabel: { fontFamily: fonts.regular, fontSize: 13, color: 'rgba(255,255,255,0.75)' },
  section: {
    fontFamily: fonts.condensed,
    fontSize: 12,
    letterSpacing: 1.4,
    color: colors.accent,
    marginTop: 10,
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rank: { width: 18, fontFamily: fonts.bold, fontSize: 16, color: '#FFFFFF', textAlign: 'center' },
  lineTitle: { fontFamily: fonts.semibold, fontSize: 15, color: '#FFFFFF' },
  lineSub: { fontFamily: fonts.regular, fontSize: 12, color: 'rgba(255,255,255,0.7)' },
  artists: { fontFamily: fonts.semibold, fontSize: 14, color: '#FFFFFF', lineHeight: 22 },
  foot: { fontFamily: fonts.regular, fontSize: 12, color: 'rgba(255,255,255,0.7)', marginTop: 6 },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 24,
  },
});
