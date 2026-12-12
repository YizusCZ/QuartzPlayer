import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Share, StyleSheet, TextInput, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { LinearGradient } from 'expo-linear-gradient';
import * as Sharing from 'expo-sharing';
import {
  Circle,
  Group,
  Image as SkiaImage,
  ImageFormat,
  LinearGradient as SkiaLinearGradient,
  Rect,
  RoundedRect,
  Skia,
  Text as SkiaText,
  drawAsImage,
  vec,
  type SkFont,
} from '@shopify/react-native-skia';
import { playbackTime } from '@/audio/clock';
import { loadSkiaFaces } from '@/components/skiaFonts';
import { Artwork } from '@/components/ui/Artwork';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Sheet, SheetTitle } from '@/components/ui/Sheet';
import { Txt } from '@/components/ui/Txt';
import { tap } from '@/lib/haptics';
import { formatTime, type Track } from '@/library/types';
import { loadLyrics } from '@/lyrics/loader';
import { snapshotTrackForDedication, useDedications, type Dedication, type DedicationStyle } from '@/store/dedications';
import { trackById, useLibrary } from '@/store/library';
import { useUI } from '@/store/ui';
import { colors, fonts, radius, useAccent, withAlpha } from '@/theme';

const STYLE_OPTIONS: { id: DedicationStyle; label: string; icon: IconName }[] = [
  { id: 'glass', label: 'Cristal', icon: 'auto-fix' },
  { id: 'cassette', label: 'Mixtape', icon: 'cassette' },
  { id: 'vinyl', label: 'Vinilo', icon: 'disc' },
];

const TEMPLATES: { tag: string; message: string }[] = [
  { tag: 'Especial', message: 'Escuché esta canción y pensé en ti al instante.' },
  { tag: 'Romántica', message: 'Cada verso de esta canción me recuerda por qué eres mi lugar favorito.' },
  { tag: 'Amistad', message: 'Para nuestra banda sonora de siempre. ¡Súbele el volumen!' },
  { tag: 'Ánimo', message: 'Te dejo esta canción para acompañarte hoy y recordarte todo lo que vales.' },
];

type DraftDedication = Omit<Dedication, 'id' | 'createdAt'>;

/**
 * Interactive visual postcard rendered inside both the Dedication creator sheet
 * and the saved Dedications vault screen (`/dedications`).
 */
export function DedicationCardPreview({ item }: { item: DraftDedication }) {
  const isCassette = item.style === 'cassette';
  const isVinyl = item.style === 'vinyl';
  const toLabel = item.to.trim() || 'Alguien especial';
  const msgLabel = item.message.trim() || 'Escuché esta canción y pensé en ti.';

  if (isCassette) {
    return (
      <View style={[styles.cardBase, styles.cassetteShell]}>
        <View style={styles.cassettePaper}>
          <LinearGradient
            colors={[item.accent, '#FF944D', '#FFD166']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={styles.cassetteStripe}
          />
          <View style={styles.cassetteTopRow}>
            <Txt style={styles.cassetteSide}>LADO A · MIXTAPE</Txt>
            {item.timestampSec != null ? (
              <View style={styles.cassetteTimeBadge}>
                <Icon name="clock-outline" size={12} color="#3A2F28" />
                <Txt style={styles.cassetteTimeText}>{formatTime(item.timestampSec)}</Txt>
              </View>
            ) : null}
          </View>

          <Txt numberOfLines={1} style={styles.cassetteHandTo}>
            Para: {toLabel}
          </Txt>

          <Txt numberOfLines={4} style={styles.cassetteHandBody}>
            “{msgLabel}”
          </Txt>

          {item.lyricQuote ? (
            <View style={styles.cassetteLyricBox}>
              <Icon name="music-note" size={13} color={item.accent} />
              <Txt numberOfLines={2} style={styles.cassetteLyricText}>
                {item.lyricQuote}
              </Txt>
            </View>
          ) : null}

          <View style={styles.cassetteSongFooter}>
            <Artwork uri={item.track.artwork} seed={item.track.album} size={46} radius={8} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt numberOfLines={1} style={styles.cassetteSongTitle}>
                {item.track.title}
              </Txt>
              <Txt numberOfLines={1} style={styles.cassetteSongArtist}>
                {item.track.artist}
              </Txt>
            </View>
            {item.from?.trim() ? (
              <Txt numberOfLines={1} style={styles.cassetteFrom}>
                — {item.from.trim()}
              </Txt>
            ) : null}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.cardBase, isVinyl ? styles.vinylCard : styles.glassCard]}>
      <LinearGradient
        colors={
          isVinyl
            ? ['#17161E', '#0D0C12', '#1C1524']
            : [withAlpha(item.accent, 0.38), 'rgba(20,20,32,0.92)', 'rgba(12,12,20,0.98)']
        }
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      <View style={styles.cardTopMeta}>
        <View
          style={[
            styles.toPill,
            { backgroundColor: withAlpha(item.accent, 0.2), borderColor: withAlpha(item.accent, 0.45) },
          ]}
        >
          <Icon name="heart" size={12} color={item.accent} />
          <Txt numberOfLines={1} style={[styles.toPillText, { color: '#FFFFFF' }]}>
            Para {toLabel}
          </Txt>
        </View>
        {item.timestampSec != null ? (
          <View style={styles.timePill}>
            <Icon name="clock-outline" size={12} color="rgba(255,255,255,0.82)" />
            <Txt style={styles.timePillText}>Minuto {formatTime(item.timestampSec)}</Txt>
          </View>
        ) : null}
      </View>

      <View style={styles.trackHeroRow}>
        <View style={styles.artStage}>
          {isVinyl ? (
            <View style={styles.vinylDisc}>
              <View style={[styles.vinylCenter, { backgroundColor: item.accent }]} />
            </View>
          ) : null}
          <Artwork uri={item.track.artwork} seed={item.track.album} size={74} radius={12} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3, marginLeft: isVinyl ? 18 : 0 }}>
          <Txt variant="heading" numberOfLines={2} style={{ color: '#FFFFFF', fontSize: 17, lineHeight: 21 }}>
            {item.track.title}
          </Txt>
          <Txt variant="caption" numberOfLines={1} style={{ color: 'rgba(255,255,255,0.74)' }}>
            {item.track.artist}
          </Txt>
          <Txt variant="caption" numberOfLines={1} style={{ color: 'rgba(255,255,255,0.52)', fontSize: 11.5 }}>
            {item.track.album}
          </Txt>
        </View>
      </View>

      <Txt numberOfLines={4} style={styles.messageText}>
        “{msgLabel}”
      </Txt>

      {item.lyricQuote ? (
        <View style={[styles.lyricQuoteBox, { borderLeftColor: item.accent }]}>
          <Txt numberOfLines={2} style={styles.lyricQuoteText}>
            ♪ {item.lyricQuote}
          </Txt>
        </View>
      ) : null}

      {item.from?.trim() ? (
        <View style={styles.cardFooterRow}>
          <Txt numberOfLines={1} style={styles.fromStamp}>
            Con cariño, {item.from.trim()}
          </Txt>
        </View>
      ) : null}
    </View>
  );
}

function wrapTextLines(text: string, font: SkFont, maxWidth: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

/**
 * Renders a crisp 720×920 PNG postcard via Skia offscreen rendering and opens
 * the native share sheet (with text fallback if image sharing is unavailable).
 */
export async function shareDedicationCard(item: DraftDedication): Promise<void> {
  const toLabel = item.to.trim() || 'ti';
  const msgLabel = item.message.trim() || 'Escuché esta canción y pensé en ti.';
  const ytLink = item.track.uri.startsWith('yt:')
    ? `https://music.youtube.com/watch?v=${item.track.uri.slice(3)}`
    : undefined;

  const shareText = [
    `💌 Dedicatoria para ${toLabel}`,
    `🎵 ${item.track.title} — ${item.track.artist}`,
    item.timestampSec != null ? `⏱ Escúchala en el minuto ${formatTime(item.timestampSec)}` : null,
    `“${msgLabel}”`,
    item.lyricQuote ? `♪ «${item.lyricQuote}»` : null,
    item.from?.trim() ? `— ${item.from.trim()}` : null,
    ytLink,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const canShareFile = await Sharing.isAvailableAsync();
    if (canShareFile) {
      const faces = await loadSkiaFaces();
      let coverImg = null;
      if (item.track.artwork) {
        try {
          const data = await Skia.Data.fromURI(item.track.artwork);
          coverImg = Skia.Image.MakeImageFromEncoded(data);
        } catch {
          coverImg = null;
        }
      }

      const W = 720;
      const H = 920;
      const isCassette = item.style === 'cassette';
      const titleFont = Skia.Font(faces.bold, 34);
      const artistFont = Skia.Font(faces.medium, 23);
      const bodyFont = Skia.Font(isCassette ? faces.hand : faces.semibold, isCassette ? 36 : 28);
      const quoteFont = Skia.Font(faces.medium, 22);
      const smallFont = Skia.Font(faces.bold, 18);
      const brandFont = Skia.Font(faces.brand, 15);

      const msgLines = wrapTextLines(`“${msgLabel}”`, bodyFont, W - 128, 4);
      const quoteLines = item.lyricQuote ? wrapTextLines(`♪ ${item.lyricQuote}`, quoteFont, W - 148, 2) : [];
      const titleLines = wrapTextLines(item.track.title, titleFont, W - 290, 2);

      const bgTop = isCassette ? '#F5EFE4' : item.style === 'vinyl' ? '#171520' : '#1E1A2E';
      const bgBot = isCassette ? '#EAE0CE' : '#0B0B12';
      const fg = isCassette ? '#1F1A17' : '#FFFFFF';
      const subFg = isCassette ? '#5C4F45' : 'rgba(255,255,255,0.74)';

      const skElement = (
        <Group>
          <Rect x={0} y={0} width={W} height={H}>
            <SkiaLinearGradient start={vec(0, 0)} end={vec(W, H)} colors={[bgTop, bgBot]} />
          </Rect>
          {!isCassette ? (
            <Circle cx={W * 0.82} cy={140} r={240} color={withAlpha(item.accent, 0.28)} />
          ) : (
            <Rect x={40} y={40} width={W - 80} height={18} color={item.accent} />
          )}
          <RoundedRect
            x={36}
            y={36}
            width={W - 72}
            height={H - 72}
            r={34}
            color={isCassette ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.06)'}
          />

          <SkiaText x={68} y={104} text={`PARA: ${toLabel.toUpperCase()}`} font={smallFont} color={item.accent} />
          {item.timestampSec != null ? (
            <SkiaText
              x={W - 230}
              y={104}
              text={`MIN ${formatTime(item.timestampSec)}`}
              font={smallFont}
              color={subFg}
            />
          ) : null}

          {coverImg ? (
            <Group clip={{ x: 68, y: 142, width: 168, height: 168 }}>
              <SkiaImage image={coverImg} x={68} y={142} width={168} height={168} fit="cover" />
            </Group>
          ) : (
            <RoundedRect x={68} y={142} width={168} height={168} r={22} color={item.accent} />
          )}

          {titleLines.map((line, idx) => (
            <SkiaText key={idx} x={260} y={196 + idx * 40} text={line} font={titleFont} color={fg} />
          ))}
          <SkiaText
            x={260}
            y={196 + titleLines.length * 40 + 10}
            text={item.track.artist}
            font={artistFont}
            color={subFg}
          />

          {msgLines.map((line, idx) => (
            <SkiaText key={idx} x={68} y={392 + idx * 44} text={line} font={bodyFont} color={fg} />
          ))}

          {quoteLines.length > 0 ? (
            <Group>
              <Rect x={68} y={596} width={5} height={quoteLines.length * 32 + 16} color={item.accent} />
              {quoteLines.map((line, idx) => (
                <SkiaText key={idx} x={88} y={622 + idx * 32} text={line} font={quoteFont} color={subFg} />
              ))}
            </Group>
          ) : null}

          {item.from?.trim() ? (
            <SkiaText x={68} y={H - 118} text={`Con cariño, ${item.from.trim()}`} font={artistFont} color={fg} />
          ) : null}
          <SkiaText x={68} y={H - 72} text="QUARTZ MUSIC" font={brandFont} color={item.accent} />
        </Group>
      );

      const skImg = await drawAsImage(skElement, { width: W, height: H });
      const raster = skImg?.makeNonTextureImage() ?? skImg;
      const bytes = raster?.encodeToBytes(ImageFormat.PNG);
      if (bytes && bytes.length > 0) {
        const out = new File(Paths.cache, `quartz_dedicatoria_${Date.now()}.png`);
        out.write(bytes);
        await Sharing.shareAsync(out.uri, {
          mimeType: 'image/png',
          dialogTitle: `Dedicatoria · ${item.track.title}`,
        });
        return;
      }
    }
  } catch {
    // Fall back to text share below
  }

  await Share.share({ message: shareText });
}

function DedicationComposer({ track, onClose }: { track: Track; onClose: () => void }) {
  const accent = useAccent();
  const showToast = useUI((s) => s.showToast);
  const addDedication = useDedications((s) => s.add);

  const [style, setStyle] = useState<DedicationStyle>('glass');
  const [to, setTo] = useState('');
  const [from, setFrom] = useState('');
  const [message, setMessage] = useState(TEMPLATES[0].message);
  const [includeMoment, setIncludeMoment] = useState(false);
  const [momentSec, setMomentSec] = useState(0);
  const [lyricLines, setLyricLines] = useState<string[]>([]);
  const [selectedLyric, setSelectedLyric] = useState<string | undefined>(undefined);
  const [showLyricPicker, setShowLyricPicker] = useState(false);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    void loadLyrics(track, ctrl.signal).then((res) => {
      if (ctrl.signal.aborted) return;
      const raw =
        res.kind === 'synced'
          ? res.lines.map((l) => l.text.trim())
          : res.kind === 'plain'
            ? res.text.split('\n').map((l) => l.trim())
            : [];
      const unique = Array.from(new Set(raw.filter((l) => l.length >= 10 && l.length <= 95))).slice(0, 24);
      setLyricLines(unique);
    });
    return () => ctrl.abort();
  }, [track]);

  const draft: DraftDedication = {
    to: to.trim() || 'Alguien especial',
    from: from.trim() || undefined,
    message: message.trim() || TEMPLATES[0].message,
    lyricQuote: selectedLyric,
    timestampSec: includeMoment ? momentSec : undefined,
    style,
    accent,
    track: snapshotTrackForDedication(track),
  };

  const handleSave = () => {
    tap('medium');
    addDedication(draft);
    showToast('Dedicatoria guardada en tu cofre');
    onClose();
  };

  const handleShare = async () => {
    if (sharing) return;
    tap('medium');
    setSharing(true);
    try {
      addDedication(draft);
      await shareDedicationCard(draft);
      onClose();
    } finally {
      setSharing(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.sheetScroll}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <DedicationCardPreview item={draft} />

      {/* Style selector */}
      <View style={styles.styleRow}>
        {STYLE_OPTIONS.map((opt) => {
          const active = style === opt.id;
          return (
            <Pressable
              key={opt.id}
              onPress={() => {
                tap('select');
                setStyle(opt.id);
              }}
              style={[styles.styleChip, active && { backgroundColor: colors.accentSoft, borderColor: colors.accent }]}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
            >
              <Icon name={opt.icon} size={17} color={active ? colors.accent : colors.textDim} />
              <Txt variant="bodyStrong" style={[{ fontSize: 13 }, active && { color: colors.accent }]}>
                {opt.label}
              </Txt>
            </Pressable>
          );
        })}
      </View>

      {/* Recipient & Sender */}
      <View style={styles.twoInputs}>
        <View style={{ flex: 1, gap: 4 }}>
          <Txt variant="caption" style={styles.fieldLabel}>
            Para quién
          </Txt>
          <TextInput
            value={to}
            onChangeText={setTo}
            placeholder="Ej. Sofía, Mi mejor amigo…"
            placeholderTextColor={colors.textMute}
            style={styles.input}
            maxLength={40}
          />
        </View>
        <View style={{ width: '42%', gap: 4 }}>
          <Txt variant="caption" style={styles.fieldLabel}>
            De parte de (opc.)
          </Txt>
          <TextInput
            value={from}
            onChangeText={setFrom}
            placeholder="Tu nombre"
            placeholderTextColor={colors.textMute}
            style={styles.input}
            maxLength={28}
          />
        </View>
      </View>

      {/* Message + Quick templates */}
      <View style={{ gap: 6 }}>
        <View style={styles.labelBetween}>
          <Txt variant="caption" style={styles.fieldLabel}>
            Tu mensaje
          </Txt>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {TEMPLATES.map((tpl) => (
              <Pressable
                key={tpl.tag}
                onPress={() => {
                  tap('select');
                  setMessage(tpl.message);
                }}
                style={styles.tplChip}
              >
                <Txt variant="caption" style={{ color: colors.accent, fontSize: 11.5, fontFamily: fonts.semibold }}>
                  {tpl.tag}
                </Txt>
              </Pressable>
            ))}
          </ScrollView>
        </View>
        <TextInput
          value={message}
          onChangeText={setMessage}
          placeholder="Escribe lo que te hace sentir esta canción…"
          placeholderTextColor={colors.textMute}
          multiline
          maxLength={180}
          style={[styles.input, styles.multilineInput]}
        />
      </View>

      {/* Special attachments: Current timestamp & Lyric quote */}
      <View style={styles.attachRow}>
        <Pressable
          onPress={() => {
            tap('select');
            if (!includeMoment) {
              setMomentSec(Math.max(0, Math.floor(playbackTime())));
              setIncludeMoment(true);
            } else {
              setIncludeMoment(false);
            }
          }}
          style={[
            styles.attachPill,
            includeMoment && { borderColor: colors.accent, backgroundColor: colors.accentSoft },
          ]}
        >
          <Icon name="clock-outline" size={16} color={includeMoment ? colors.accent : colors.textDim} />
          <Txt variant="caption" style={{ color: includeMoment ? colors.accent : colors.text }}>
            {includeMoment ? `Momento ${formatTime(momentSec)}` : 'Marcar minuto actual'}
          </Txt>
        </Pressable>

        {lyricLines.length > 0 ? (
          <Pressable
            onPress={() => {
              tap('select');
              setShowLyricPicker((v) => !v);
            }}
            style={[
              styles.attachPill,
              selectedLyric != null && { borderColor: colors.accent, backgroundColor: colors.accentSoft },
            ]}
          >
            <Icon name="format-quote-close" size={16} color={selectedLyric ? colors.accent : colors.textDim} />
            <Txt variant="caption" style={{ color: selectedLyric ? colors.accent : colors.text }}>
              {selectedLyric ? 'Cambiar verso' : 'Citar un verso'}
            </Txt>
          </Pressable>
        ) : null}
      </View>

      {showLyricPicker && lyricLines.length > 0 ? (
        // Its own scroll inside a fixed-height box: the verses used to spill over the buttons below.
        <ScrollView
          style={styles.lyricPickerBox}
          contentContainerStyle={{ padding: 6, gap: 2 }}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator
        >
          {selectedLyric ? (
            <Pressable
              onPress={() => {
                setSelectedLyric(undefined);
                setShowLyricPicker(false);
              }}
              style={styles.lyricOption}
            >
              <Txt variant="caption" style={{ color: colors.danger }}>
                Quitar verso citado
              </Txt>
            </Pressable>
          ) : null}
          {lyricLines.map((line, i) => {
            const picked = selectedLyric === line;
            return (
              <Pressable
                key={i}
                onPress={() => {
                  tap('select');
                  setSelectedLyric(line);
                  setShowLyricPicker(false);
                }}
                style={[styles.lyricOption, picked && { backgroundColor: colors.accentSoft }]}
              >
                <Txt variant="caption" numberOfLines={1} style={{ color: picked ? colors.accent : colors.text }}>
                  ♪ {line}
                </Txt>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {/* Actions */}
      <View style={styles.footerButtons}>
        <Pressable onPress={handleSave} style={styles.saveBtn} accessibilityRole="button">
          <Icon name="bookmark-outline" size={19} color={colors.text} />
          <Txt variant="bodyStrong">Guardar</Txt>
        </Pressable>
        <Pressable
          onPress={handleShare}
          disabled={sharing}
          style={[styles.shareBtn, { backgroundColor: colors.accent }]}
          accessibilityRole="button"
        >
          {sharing ? (
            <ActivityIndicator size="small" color={colors.onAccent} />
          ) : (
            <>
              <Icon name="share-variant" size={19} color={colors.onAccent} />
              <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                Compartir postal
              </Txt>
            </>
          )}
        </Pressable>
      </View>
    </ScrollView>
  );
}

/** Global Dedication Sheet mounted once in RootLayout (`src/app/_layout.tsx`). */
export function DedicationSheet() {
  const dedicateId = useUI((s) => s.dedicateFor);
  const openDedicate = useUI((s) => s.openDedicate);
  const track = useLibrary((s) => trackById(s, dedicateId ?? undefined));

  return (
    <Sheet visible={!!track} onClose={() => openDedicate(null)}>
      <SheetTitle sub="Crea y comparte una postal musical personalizada">Dedicar canción</SheetTitle>
      {track ? <DedicationComposer key={track.id} track={track} onClose={() => openDedicate(null)} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sheetScroll: {
    paddingHorizontal: 18,
    paddingBottom: 14,
    gap: 14,
  },
  cardBase: {
    borderRadius: 22,
    overflow: 'hidden',
    padding: 18,
    gap: 12,
  },
  glassCard: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  vinylCard: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  cassetteShell: {
    backgroundColor: '#24201E',
    padding: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  cassettePaper: {
    backgroundColor: '#F5EFE4',
    borderRadius: 14,
    padding: 14,
    gap: 8,
  },
  cassetteStripe: {
    height: 7,
    borderRadius: 4,
    marginBottom: 2,
  },
  cassetteTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cassetteSide: {
    fontFamily: fonts.condensedBold,
    fontSize: 11.5,
    letterSpacing: 1.2,
    color: '#635347',
  },
  cassetteTimeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(58,47,40,0.10)',
  },
  cassetteTimeText: {
    fontFamily: fonts.semibold,
    fontSize: 11,
    color: '#3A2F28',
  },
  cassetteHandTo: {
    fontFamily: fonts.hand,
    fontSize: 23,
    color: '#1D1714',
  },
  cassetteHandBody: {
    fontFamily: fonts.hand,
    fontSize: 20,
    lineHeight: 24,
    color: '#2E2520',
  },
  cassetteLyricBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.05)',
  },
  cassetteLyricText: {
    flex: 1,
    fontFamily: fonts.medium,
    fontSize: 12,
    color: '#4B3E35',
  },
  cassetteSongFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(58,47,40,0.18)',
  },
  cassetteSongTitle: {
    fontFamily: fonts.bold,
    fontSize: 13.5,
    color: '#1D1714',
  },
  cassetteSongArtist: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: '#5C4F45',
  },
  cassetteFrom: {
    fontFamily: fonts.hand,
    fontSize: 18,
    color: '#3A2F28',
    maxWidth: 110,
  },
  cardTopMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  toPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '68%',
  },
  toPillText: {
    fontFamily: fonts.semibold,
    fontSize: 12,
  },
  timePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.10)',
  },
  timePillText: {
    fontFamily: fonts.medium,
    fontSize: 11,
    color: 'rgba(255,255,255,0.85)',
  },
  trackHeroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  artStage: {
    width: 74,
    height: 74,
    justifyContent: 'center',
  },
  vinylDisc: {
    position: 'absolute',
    left: 24,
    width: 70,
    height: 70,
    borderRadius: 35,
    backgroundColor: '#111115',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  vinylCenter: {
    width: 22,
    height: 22,
    borderRadius: 11,
  },
  messageText: {
    fontFamily: fonts.semibold,
    fontSize: 16,
    lineHeight: 22,
    color: '#FFFFFF',
  },
  lyricQuoteBox: {
    borderLeftWidth: 3,
    paddingLeft: 10,
    paddingVertical: 2,
  },
  lyricQuoteText: {
    fontFamily: fonts.medium,
    fontSize: 12.5,
    lineHeight: 17,
    color: 'rgba(255,255,255,0.82)',
  },
  cardFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingTop: 4,
  },
  fromStamp: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: 'rgba(255,255,255,0.78)',
    maxWidth: '100%',
  },
  styleRow: {
    flexDirection: 'row',
    gap: 8,
  },
  styleChip: {
    flex: 1,
    height: 38,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  twoInputs: {
    flexDirection: 'row',
    gap: 10,
  },
  fieldLabel: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 12,
  },
  labelBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tplChip: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  input: {
    height: 42,
    borderRadius: 12,
    paddingHorizontal: 13,
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 14.5,
  },
  multilineInput: {
    height: 76,
    paddingTop: 10,
    paddingBottom: 10,
    textAlignVertical: 'top',
  },
  attachRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  attachPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  lyricPickerBox: {
    maxHeight: 220,
    flexGrow: 0,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  lyricOption: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
  },
  footerButtons: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 2,
  },
  saveBtn: {
    paddingHorizontal: 18,
    height: 46,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  shareBtn: {
    flex: 1,
    height: 46,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
});
