/**
 * The bar along the bottom of the five main places: Inicio, Novedades,
 * Biblioteca, Buscar and Salas. Each of those screens draws it (with the mini
 * player floating just above), so it cross-dissolves in place with the cut.
 *
 * Navigation keeps the stack shallow: Inicio is always the root, any other
 * place replaces the one you are on, and going back from any of them lands on
 * Inicio.
 */
import { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, View } from 'react-native';
import { router, usePathname, type Href } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { useTourRef } from '@/components/tour/Tour';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { useJam } from '@/jam/store';
import { trackById, useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { colors, fonts, glassOn, miseOn, useAccent } from '@/theme';

export type TabId = 'home' | 'news' | 'library' | 'search' | 'rooms';

const TABS: { id: TabId; path: string; label: string; icon: IconName; iconOn: IconName }[] = [
  { id: 'home', path: '/', label: 'Inicio', icon: 'home-variant-outline', iconOn: 'home-variant' },
  { id: 'news', path: '/novedades', label: 'Novedades', icon: 'creation-outline', iconOn: 'creation' },
  { id: 'library', path: '/biblioteca', label: 'Biblioteca', icon: 'bookshelf', iconOn: 'bookshelf' },
  { id: 'search', path: '/search', label: 'Buscar', icon: 'magnify', iconOn: 'magnify' },
  { id: 'rooms', path: '/jam', label: 'Salas', icon: 'account-group-outline', iconOn: 'account-group' },
];

export const TAB_BAR_HEIGHT = 58;
const FADE = 36;

const TAB_PATHS = new Set(TABS.map((t) => t.path));

/** Go to one of the five places, the way a bottom bar should. */
/** Inicio, Novedades and Biblioteca live together in the (tabs) navigator. */
const KEPT = new Set(['/', '/novedades', '/biblioteca']);

export function goTab(id: TabId, from: string) {
  const tab = TABS.find((t) => t.id === id);
  if (!tab || tab.path === from) return;
  // Buscar opened from here is the place itself, not a search over another screen.
  // Buscar and Salas are stack screens: `tab` also tells the stack to show them with no transition,
  // the same instant cut as between the other three places, whatever the app style.
  const href = (KEPT.has(tab.path) ? tab.path : { pathname: tab.path, params: { tab: '1' } }) as Href;
  if (KEPT.has(tab.path)) {
    // Between kept tabs: just show it. From Buscar / Salas: back down to the tabs, then that one.
    if (KEPT.has(from)) router.navigate(href);
    else router.dismissTo(href);
  } else if (KEPT.has(from) || !TAB_PATHS.has(from)) router.push(href);
  else router.replace(href);
}

/** Hidden while typing: the keyboard owns the bottom of the screen. */
function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setOpen(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}

export function TabBar({ current }: { current: TabId }) {
  useAccent();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const inRoom = useJam((s) => s.status === 'joined');
  const tourRef = useTourRef('tabbar');
  if (useKeyboardOpen()) return null;
  return (
    <View
      ref={tourRef}
      collapsable={false}
      style={[styles.bar, { paddingBottom: insets.bottom, height: TAB_BAR_HEIGHT + insets.bottom }]}
      accessibilityRole="tablist"
    >
      {TABS.map((t) => {
        const on = t.id === current;
        return (
          <Pressable
            key={t.id}
            onPress={() => {
              if (on) return;
              tap('select');
              goTab(t.id, pathname);
            }}
            style={styles.item}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={t.label}
          >
            {/* The lit one: a short line of the accent, like the tally light on a camera. */}
            <View style={[styles.tally, on && { backgroundColor: colors.accent }]} />
            <View>
              <Icon name={on ? t.iconOn : t.icon} size={24} color={on ? colors.text : colors.textMute} />
              {t.id === 'rooms' && inRoom ? <View style={[styles.live, { borderColor: colors.base }]} /> : null}
            </View>
            <Txt style={[styles.label, { color: on ? colors.text : colors.textMute }]} numberOfLines={1}>
              {t.label}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Bottom padding a scrolling screen needs so its last row clears the dock. */
export function useDockInset() {
  const insets = useSafeAreaInsets();
  const id = usePlayer(currentTrackId);
  const shown = useLibrary((s) => !!id && !!trackById(s, id));
  return insets.bottom + TAB_BAR_HEIGHT + (shown ? MINI_PLAYER_HEIGHT + 14 : 0) + 24;
}

/** The mini player riding just above the tab bar, and the bar. */
export function BottomDock({ current }: { current: TabId }) {
  const insets = useSafeAreaInsets();
  const bar = TAB_BAR_HEIGHT + insets.bottom;
  return (
    <>
      {/* What scrolls under the dock fades into the bar instead of being cut by it. */}
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(6,6,7,0)', miseOn ? 'rgba(6,6,7,0.85)' : 'rgba(0,0,0,0.55)']}
        style={[styles.fade, { bottom: bar }]}
      />
      <MiniPlayer lift={bar} />
      <TabBar current={current} />
    </>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'stretch',
    // Solid: in Mise it is the bottom letterbox bar of the frame.
    backgroundColor: miseOn ? colors.base : glassOn ? 'rgb(16,16,22)' : colors.base,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: miseOn ? 'rgba(255,248,236,0.1)' : colors.line,
  },
  fade: { position: 'absolute', left: 0, right: 0, height: FADE },
  item: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  tally: { position: 'absolute', top: 0, width: 22, height: 2, borderRadius: 1 },
  label: { fontFamily: fonts.medium, fontSize: 11.5, letterSpacing: 0.2 },
  live: {
    position: 'absolute',
    top: -1,
    right: -3,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderWidth: 1.5,
    backgroundColor: colors.danger,
  },
});
