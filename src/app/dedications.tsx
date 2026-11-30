import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DedicationCardPreview, shareDedicationCard } from '@/components/DedicationSheet';
import { MiniPlayer, MINI_PLAYER_HEIGHT } from '@/components/MiniPlayer';
import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { formatTime } from '@/library/types';
import { playDedicatedTrack, useDedications, type Dedication } from '@/store/dedications';
import { trackById, useLibrary } from '@/store/library';
import { currentTrackId, usePlayer } from '@/store/player';
import { useUI } from '@/store/ui';
import { colors, glassEdge, radius, useAccent } from '@/theme';

export default function DedicationsScreen() {
  useAccent();
  const insets = useSafeAreaInsets();
  const items = useDedications((s) => s.items);
  const remove = useDedications((s) => s.remove);
  const activeId = usePlayer(currentTrackId);
  const activeTrack = useLibrary((s) => trackById(s, activeId));
  const { askConfirm, openDedicate, showToast } = useUI();

  const handlePlay = (d: Dedication) => {
    tap('medium');
    const ok = playDedicatedTrack(d);
    if (!ok) {
      showToast('Esta canción local ya no está disponible');
      return;
    }
    showToast(
      d.timestampSec != null
        ? `Reproduciendo desde ${formatTime(d.timestampSec)}`
        : `Reproduciendo «${d.track.title}»`,
    );
  };

  const handleDelete = (d: Dedication) => {
    tap('select');
    askConfirm({
      title: 'Eliminar dedicatoria',
      message: `¿Quieres borrar la dedicatoria para ${d.to} de «${d.track.title}»?`,
      confirmLabel: 'Eliminar',
      destructive: true,
      artwork: d.track.artwork,
      icon: 'delete-outline',
      onConfirm: () => {
        remove(d.id);
        showToast('Dedicatoria eliminada');
      },
    });
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 6 }]}>
      <View style={styles.header}>
        <IconButton icon="arrow-left" label="Volver" onPress={() => router.back()} />
        <View style={{ flex: 1 }}>
          <Txt variant="title" numberOfLines={1}>
            Dedicatorias
          </Txt>
          <Txt variant="caption" numberOfLines={1}>
            Tus postales y momentos musicales guardados
          </Txt>
        </View>
        {activeTrack ? (
          <Pressable
            onPress={() => {
              tap('medium');
              openDedicate(activeTrack.id);
            }}
            style={[styles.newBtn, { backgroundColor: colors.accent }]}
            accessibilityRole="button"
            accessibilityLabel="Dedicar la canción actual"
          >
            <Icon name="heart-plus-outline" size={18} color={colors.onAccent} />
            <Txt variant="bodyStrong" style={{ color: colors.onAccent, fontSize: 13 }}>
              Nueva
            </Txt>
          </Pressable>
        ) : null}
      </View>

      {items.length === 0 ? (
        <View style={styles.empty}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
            <Icon name="email-heart-outline" size={40} color={colors.accent} />
          </View>
          <Txt variant="heading" style={{ textAlign: 'center' }}>
            Tu cofre de dedicatorias está vacío
          </Txt>
          <Txt variant="body" style={styles.emptyCopy}>
            Abre cualquier canción en el reproductor o en su menú de opciones y toca «Dedicar canción» para crear una
            postal en cristal, mixtape o vinilo con tu mensaje, verso y minuto favorito.
          </Txt>
          {activeTrack ? (
            <Pressable
              onPress={() => {
                tap('medium');
                openDedicate(activeTrack.id);
              }}
              style={[styles.ctaBtn, { backgroundColor: colors.accent }]}
              accessibilityRole="button"
            >
              <Icon name="heart-plus-outline" size={19} color={colors.onAccent} />
              <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                Dedicar «{activeTrack.title}»
              </Txt>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 8,
            paddingBottom: insets.bottom + MINI_PLAYER_HEIGHT + 32,
            gap: 18,
          }}
          renderItem={({ item }) => (
            <View style={styles.entryWrap}>
              <DedicationCardPreview item={item} />
              <View style={styles.entryActions}>
                <Pressable onPress={() => handlePlay(item)} style={styles.actionPill} accessibilityRole="button">
                  <Icon name="play" size={18} color={colors.accent} />
                  <Txt variant="bodyStrong" style={{ fontSize: 13 }}>
                    {item.timestampSec != null ? `Escuchar (${formatTime(item.timestampSec)})` : 'Escuchar'}
                  </Txt>
                </Pressable>
                <Pressable
                  onPress={() => {
                    tap('select');
                    void shareDedicationCard(item);
                  }}
                  style={styles.actionPill}
                  accessibilityRole="button"
                >
                  <Icon name="share-variant" size={17} color={colors.text} />
                  <Txt variant="bodyStrong" style={{ fontSize: 13 }}>
                    Compartir
                  </Txt>
                </Pressable>
                <IconButton
                  icon="delete-outline"
                  size={20}
                  color={colors.textDim}
                  label="Eliminar dedicatoria"
                  onPress={() => handleDelete(item)}
                />
              </View>
            </View>
          )}
        />
      )}

      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingBottom: 10,
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 19,
    marginRight: 6,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 14,
    paddingBottom: MINI_PLAYER_HEIGHT,
  },
  emptyIcon: {
    width: 78,
    height: 78,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCopy: {
    textAlign: 'center',
    color: colors.textDim,
    lineHeight: 21,
  },
  ctaBtn: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 22,
    height: 46,
    borderRadius: 23,
  },
  entryWrap: {
    gap: 8,
  },
  entryActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionPill: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.surface2,
    ...glassEdge,
  },
});
