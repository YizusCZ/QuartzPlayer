/**
 * What lives below the player, Spotify style: scroll past the controls and the
 * song's story follows: the artist (portrait, bio, key facts), the song
 * (summary, release details), trivia, and the dedication.
 *
 * Rendered inside the player's own scroll (no nested ScrollView), so it costs
 * nothing until the person scrolls to it; the data loads when it mounts.
 */
import { memo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Artwork } from '@/components/ui/Artwork';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import type { Track } from '@/library/types';
import { useTrackInsights, type TrackFact } from '@/media/insights';
import { useArtistMedia } from '@/media/motion';
import { colors, fonts, radius, withAlpha } from '@/theme';

const FACT_ICONS: Record<TrackFact['icon'], IconName> = {
  sparkles: 'star-four-points-outline',
  album: 'album',
  history: 'history',
  waveform: 'waveform',
};

type Props = {
  track: Track;
  /** Bottom safe-area inset, so the last section clears the gesture bar. */
  bottomInset: number;
  onOpenArtist: () => void;
  onOpenAlbum: () => void;
  onDedicate: () => void;
  onOpenDedicationsVault: () => void;
};

/** Placeholder lines while Wikipedia / Wikidata answer. */
function Skeleton({ lines }: { lines: number }) {
  return (
    <View style={{ gap: 9, paddingTop: 2 }}>
      {Array.from({ length: lines }, (_, i) => (
        <View key={i} style={[styles.skeleton, { width: i === lines - 1 ? '62%' : '100%' }]} />
      ))}
    </View>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <Txt style={styles.heading} accessibilityRole="header">
      {children}
    </Txt>
  );
}

export const PlayerDetails = memo(function PlayerDetails({
  track,
  bottomInset,
  onOpenArtist,
  onOpenAlbum,
  onDedicate,
  onOpenDedicationsVault,
}: Props) {
  const insights = useTrackInsights(track, true);
  const artistMedia = useArtistMedia(insights.artistName);
  const portrait = artistMedia?.artwork ?? null;
  const [bioOpen, setBioOpen] = useState(false);
  const bioLong = insights.artistBio.length > 260;

  return (
    <View style={[styles.panel, { paddingBottom: bottomInset + 36 }]}>
      <View style={styles.grabber} />

      {/* ── Artist ── */}
      <View style={styles.section}>
        <Heading>Sobre el artista</Heading>
        <Pressable
          onPress={() => {
            tap('select');
            onOpenArtist();
          }}
          style={styles.portrait}
          accessibilityRole="button"
          accessibilityLabel={`Ver perfil de ${insights.artistName}`}
        >
          {portrait ? (
            <Image
              source={{ uri: portrait }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              contentPosition="top"
              transition={260}
            />
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.center]}>
              <Artwork uri={track.artwork} seed={insights.artistName} size={168} radius={84} />
            </View>
          )}
          <LinearGradient
            colors={['rgba(11,11,12,0)', 'rgba(11,11,12,0.5)', 'rgba(11,11,12,0.94)']}
            locations={[0.35, 0.7, 1]}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.portraitMeta}>
            <Txt numberOfLines={2} style={styles.portraitName}>
              {insights.artistName}
            </Txt>
            <Txt numberOfLines={1} style={styles.portraitSub}>
              {insights.artistSubtitle}
            </Txt>
          </View>
          <View style={styles.portraitGo}>
            <Icon name="arrow-top-right" size={18} color="#FFFFFF" />
          </View>
        </Pressable>

        {insights.loading ? (
          <Skeleton lines={4} />
        ) : insights.artistBio ? (
          <Pressable
            disabled={!bioLong}
            onPress={() => setBioOpen((o) => !o)}
            accessibilityRole={bioLong ? 'button' : undefined}
            accessibilityLabel={bioLong ? (bioOpen ? 'Mostrar menos' : 'Leer biografía completa') : undefined}
          >
            <Txt numberOfLines={bioOpen ? undefined : 5} style={styles.body}>
              {insights.artistBio}
            </Txt>
            {bioLong ? <Txt style={styles.more}>{bioOpen ? 'Mostrar menos' : 'Leer más'}</Txt> : null}
          </Pressable>
        ) : null}

        {insights.artistHighlights.length ? (
          <View style={styles.list}>
            {insights.artistHighlights.map((line, i) => (
              <View key={line} style={[styles.listRow, i > 0 && styles.listRule]}>
                <Txt style={styles.listText}>{line}</Txt>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* ── Song ── */}
      <View style={styles.section}>
        <Heading>Sobre la canción</Heading>
        {insights.loading ? <Skeleton lines={3} /> : <Txt style={styles.body}>{insights.songAbout}</Txt>}
        <View style={styles.specs}>
          {insights.songSpecs.map((spec) => (
            <View key={spec.label} style={styles.spec}>
              <Txt style={styles.specLabel}>{spec.label}</Txt>
              <Txt numberOfLines={2} style={styles.specValue}>
                {spec.value}
              </Txt>
            </View>
          ))}
        </View>
        <Pressable
          onPress={() => {
            tap('select');
            onOpenAlbum();
          }}
          style={styles.rowButton}
          accessibilityRole="button"
        >
          <Artwork uri={track.artwork} seed={track.album} size={44} radius={6} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt numberOfLines={1} style={styles.rowTitle}>
              {track.album}
            </Txt>
            <Txt style={styles.rowSub}>Ir al álbum</Txt>
          </View>
          <Icon name="chevron-right" size={20} color={colors.textDim} />
        </Pressable>
      </View>

      {/* ── Trivia ── */}
      {insights.loading || insights.curiosities.length ? (
        <View style={styles.section}>
          <Heading>Datos curiosos</Heading>
          {insights.loading ? (
            <Skeleton lines={3} />
          ) : (
            <View style={styles.list}>
              {insights.curiosities.map((fact, i) => (
                <View key={fact.text} style={[styles.factRow, i > 0 && styles.listRule]}>
                  <View style={{ paddingTop: 2 }}>
                    <Icon name={FACT_ICONS[fact.icon]} size={18} color={colors.accent} />
                  </View>
                  <Txt style={styles.factText}>{fact.text}</Txt>
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}

      {/* ── Dedication ── */}
      <View style={[styles.section, styles.dedicate, { backgroundColor: withAlpha(colors.accent, 0.12) }]}>
        <Txt style={styles.dedicateTitle}>¿Te recuerda a alguien?</Txt>
        <Txt style={styles.dedicateBody}>
          Convierte «{track.title}» en una postal con un verso o tu minuto favorito.
        </Txt>
        <View style={styles.dedicateRow}>
          <Pressable
            onPress={() => {
              tap('medium');
              onDedicate();
            }}
            style={[styles.primaryBtn, { backgroundColor: colors.accent }]}
            accessibilityRole="button"
          >
            <Icon name="email-heart-outline" size={18} color={colors.onAccent} />
            <Txt style={[styles.btnText, { color: colors.onAccent }]}>Dedicar</Txt>
          </Pressable>
          <Pressable
            onPress={() => {
              tap('select');
              onOpenDedicationsVault();
            }}
            style={styles.secondaryBtn}
            accessibilityRole="button"
          >
            <Txt style={styles.btnText}>Mis dedicatorias</Txt>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  panel: {
    // A shade above the page so its edge reads when it peeks under the controls.
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: 22,
    paddingTop: 10,
    gap: 44,
  },
  grabber: {
    alignSelf: 'center',
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.28)',
    marginBottom: -30,
  },
  section: { gap: 16 },
  center: { alignItems: 'center', justifyContent: 'center' },
  heading: {
    fontFamily: fonts.condensedBold,
    fontSize: 28,
    lineHeight: 30,
    letterSpacing: -0.2,
    color: colors.text,
  },
  portrait: {
    height: 300,
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: colors.surface2,
  },
  portraitMeta: { position: 'absolute', left: 18, right: 64, bottom: 16, gap: 2 },
  portraitName: {
    fontFamily: fonts.condensedBold,
    fontSize: 34,
    lineHeight: 36,
    letterSpacing: -0.3,
    color: '#FFFFFF',
  },
  portraitSub: { fontFamily: fonts.medium, fontSize: 13.5, color: 'rgba(255,255,255,0.82)' },
  portraitGo: {
    position: 'absolute',
    right: 14,
    bottom: 16,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  body: { fontFamily: fonts.regular, fontSize: 15.5, lineHeight: 23, color: 'rgba(255,255,255,0.86)' },
  more: { fontFamily: fonts.semibold, fontSize: 14, color: colors.text, marginTop: 6 },
  list: { borderRadius: radius.md, backgroundColor: colors.surface2, paddingHorizontal: 16 },
  listRow: { paddingVertical: 13 },
  listRule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.1)' },
  listText: { fontFamily: fonts.medium, fontSize: 14.5, lineHeight: 20, color: colors.text },
  specs: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 16 },
  spec: { width: '50%', paddingRight: 12, gap: 3 },
  specLabel: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.textDim },
  specValue: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 19, color: colors.text },
  rowButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
    borderRadius: radius.md,
    backgroundColor: colors.surface2,
  },
  rowTitle: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  rowSub: { fontFamily: fonts.regular, fontSize: 13, color: colors.textDim },
  factRow: { flexDirection: 'row', gap: 12, paddingVertical: 14 },
  factText: { flex: 1, fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, color: 'rgba(255,255,255,0.9)' },
  dedicate: {
    padding: 20,
    borderRadius: radius.lg,
    gap: 8,
  },
  dedicateTitle: { fontFamily: fonts.condensedBold, fontSize: 24, lineHeight: 26, color: colors.text },
  dedicateBody: { fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 21, color: 'rgba(255,255,255,0.82)' },
  dedicateRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    paddingHorizontal: 20,
    borderRadius: 22,
  },
  secondaryBtn: {
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  btnText: { fontFamily: fonts.semibold, fontSize: 14.5, color: colors.text },
  skeleton: { height: 12, borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.08)' },
});
