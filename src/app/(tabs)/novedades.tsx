/**
 * Novedades: first what your own artists just released (this year and last),
 * then YouTube Music's new releases and charts for your region. Streaming;
 * nothing is downloaded.
 */
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomDock, useDockInset } from '@/components/TabBar';
import { DownloadsButton } from '@/components/DownloadsSheet';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { friendlyError } from '@/lib/net';
import { SectionView } from '@/youtube/components';
import { artistNews } from '@/youtube/artistNews';
import { browse, type YtSection } from '@/youtube/music';
import { colors, useAccent } from '@/theme';

/** Each source fills its own place, in this order, as soon as it arrives. */
const SOURCES: ((signal: AbortSignal) => Promise<YtSection[]>)[] = [
  async (signal) => {
    const items = await artistNews(signal);
    return items.length ? [{ title: 'Lo nuevo de tus artistas', strapline: 'Según lo que escuchas', items }] : [];
  },
  async (signal) =>
    (await browse('FEmusic_new_releases', undefined, signal)).sections.map((x) => ({
      ...x,
      strapline: x.strapline ?? 'Estrenos en tu región',
    })),
  async (signal) =>
    // Charts: the trending lists and top artists (its country selector is not content).
    (await browse('FEmusic_charts', undefined, signal)).sections.filter((x) => !/pa[ií]s|country/i.test(x.title)),
];
/** Switching tabs remounts the screen: what arrived stays for a while instead of loading again. */
const FRESH_MS = 20 * 60_000;
let kept: { at: number; sections: YtSection[] } | null = null;

export default function Novedades() {
  useAccent();
  const insets = useSafeAreaInsets();
  const dockInset = useDockInset();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ attempt: number; sections: YtSection[]; error?: string } | null>(() =>
    kept && Date.now() - kept.at < FRESH_MS ? { attempt: 0, sections: kept.sections } : null,
  );

  useEffect(() => {
    if (attempt === 0 && kept && Date.now() - kept.at < FRESH_MS) return;
    const ctrl = new AbortController();
    let shown: YtSection[][] = SOURCES.map(() => []);
    let failed = 0;
    let lastError: Error | undefined;
    // Each page shows as soon as it arrives, in its own place.
    SOURCES.forEach((load, i) => {
      load(ctrl.signal)
        .then((sections) => {
          if (ctrl.signal.aborted) return;
          shown = shown.map((s, j) => (j === i ? sections.filter((x) => x.items.length) : s));
          kept = { at: Date.now(), sections: shown.flat() };
          setState({ attempt, sections: kept.sections });
        })
        .catch((e: Error) => {
          if (ctrl.signal.aborted) return;
          failed += 1;
          lastError = e;
          if (failed === SOURCES.length) setState({ attempt, sections: [], error: friendlyError(lastError) });
        });
    });
    return () => ctrl.abort();
  }, [attempt]);

  const loading = !state || state.attempt !== attempt;
  const sections = state?.attempt === attempt ? state.sections : [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 6 }}>
      <View style={styles.header}>
        <Txt variant="display" style={{ flex: 1 }} numberOfLines={1}>
          Novedades
        </Txt>
        <DownloadsButton />
      </View>
      <FlatList
        data={sections}
        keyExtractor={(s, i) => `${s.title}${i}`}
        renderItem={({ item }) => <SectionView section={item} />}
        contentContainerStyle={{ paddingBottom: dockInset }}
        initialNumToRender={3}
        windowSize={7}
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator style={{ marginTop: 48 }} color={colors.accent} />
          ) : (
            <View style={styles.empty}>
              <Txt variant="body" style={{ textAlign: 'center', color: colors.textDim }}>
                {state?.error ?? 'YouTube Music no devolvió novedades ahora mismo.'}
              </Txt>
              <Pressable
                onPress={() => (tap('select'), setAttempt((n) => n + 1))}
                style={[styles.retry, { backgroundColor: colors.accent }]}
                accessibilityRole="button"
              >
                <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                  Reintentar
                </Txt>
              </Pressable>
            </View>
          )
        }
      />
      <BottomDock current="news" />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 10, marginBottom: 8 },
  empty: { alignItems: 'center', gap: 16, paddingTop: 48, paddingHorizontal: 32 },
  retry: { paddingHorizontal: 22, paddingVertical: 11, borderRadius: 999 },
});
