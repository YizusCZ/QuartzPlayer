import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { testGeminiKey } from '@/audio/aiHost';
import { exportBackup, importBackup } from '@/lib/backup';
import { exportPlaylistsCsv } from '@/lib/playlistCsv';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useSkinList } from '@/components/cassette/customSkins';
import { isBuiltinSkin } from '@/components/cassette/skins';
import { Icon } from '@/components/ui/Icon';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { useDiscordStatus, type DiscordStatus } from '@/integrations/discord';
import { scanLibrary } from '@/library/scanner';
import { useLibrary } from '@/store/library';
import { PALETTES, useSettings, type PaletteId, type YtDownloadQuality, type CanvasQuality } from '@/store/settings';
import { AppUpdateModule } from '../../modules/app-update';
import { useUI } from '@/store/ui';
import { downloadedTracks } from '@/catalog/ytDownloads';
import { saveMissingCanvases } from '@/media/canvasDownloads';
import { CANVAS_QUALITY } from '@/media/canvasClips';
import { ACCENTS, appStyle, colors, fonts, glassEdge, radius, saveStyle, useAccent, type AppStyle } from '@/theme';
import { MODES } from '@/lib/modes';
import { checkForUpdate, installedVersion, openUpdateSheet, useAppUpdate } from '@/lib/appUpdate';

const DISCORD_STATUS: Record<DiscordStatus, string> = {
  off: 'Desactivado',
  unavailable: 'No disponible en esta versión',
  'no-discord': 'Instala Discord e inicia sesión',
  connecting: 'Esperando a que suene algo',
  ok: 'Conectado con Discord',
  error: 'Discord rechazó la actualización',
};

const STYLES: { value: AppStyle; label: string; detail: string }[] = [
  {
    value: 'mise',
    label: 'Mise',
    detail:
      'Toda la app como el reproductor: una sala oscura con lo que suena proyectado detrás, títulos de cine y fundidos entre pantallas.',
  },
  { value: 'glass', label: 'Liquid Glass', detail: 'Paneles de vidrio translúcido sobre los colores de lo que suena.' },
  { value: 'classic', label: 'Clásico', detail: 'Superficies oscuras y sólidas, sin efectos.' },
];

function confirmStyle(style: AppStyle) {
  if (style === appStyle) return;
  const name = STYLES.find((x) => x.value === style)?.label ?? style;
  useUI.getState().askConfirm({
    title: `Cambiar al estilo ${name}`,
    message: 'Quartz se reiniciará para aplicar el estilo. La música se detendrá un momento.',
    confirmLabel: 'Reiniciar',
    icon: 'shimmer',
    onConfirm: () => {
      saveStyle(style);
      AppUpdateModule?.restart();
    },
  });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Txt variant="label" style={{ paddingHorizontal: 4 }}>
        {title}
      </Txt>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

/** Locutor con IA: interruptor, clave de Gemini, frecuencia y estilo. */
function AiHostSettings() {
  const s = useSettings();
  const [key, setKey] = useState(s.geminiKey);
  const [check, setCheck] = useState<{ busy: boolean; msg?: string }>({ busy: false });
  const save = async () => {
    const k = key.trim();
    setCheck({ busy: true });
    const err = k ? await testGeminiKey(k) : null;
    if (!err) s.set({ geminiKey: k });
    setCheck({ busy: false, msg: err ?? (k ? 'Clave guardada' : 'Clave borrada') });
  };
  return (
    <>
      <Toggle
        label="Locutor entre canciones"
        detail="Una voz presenta la canción que empieza, como en la radio. Solo se envían el título y el artista de las dos canciones."
        value={s.aiHost}
        onChange={(v) => s.set({ aiHost: v })}
      />
      {s.aiHost ? (
        <>
          <Segment
            label="Quién escribe al locutor"
            options={[
              { value: 'free', label: 'Gratis, sin clave' },
              { value: 'gemini', label: 'Gemini, tu clave' },
            ]}
            value={s.aiHostProvider}
            onChange={(v) => s.set({ aiHostProvider: v })}
          />
          <View style={styles.dlQualityInfo}>
            <Txt variant="caption" style={{ color: colors.textDim }}>
              {s.aiHostProvider === 'free'
                ? 'Usa los modelos gratuitos de Pollinations: no hace falta cuenta ni clave y no cuesta nada. Si no responde, el locutor usa una frase hecha en el teléfono.'
                : 'Gemini escribe con tu propia clave de Google. Si falla, el locutor usa una frase hecha en el teléfono.'}
            </Txt>
          </View>
          {s.aiHostProvider === 'gemini' ? (
            <View style={[styles.row, { flexDirection: 'column', alignItems: 'stretch', gap: 8 }]}>
              <Txt variant="bodyStrong">Clave de la API de Gemini</Txt>
              <Txt variant="caption">
                Se consigue gratis en aistudio.google.com (Get API key). Se guarda solo en este teléfono y no se incluye
                en las copias de seguridad.
              </Txt>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TextInput
                  value={key}
                  onChangeText={setKey}
                  placeholder="AIza…"
                  placeholderTextColor={colors.textMute}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.keyInput}
                />
                <Pressable onPress={() => void save()} style={styles.keyBtn} accessibilityRole="button">
                  {check.busy ? (
                    <ActivityIndicator color={colors.onAccent} />
                  ) : (
                    <Txt variant="bodyStrong" style={{ color: colors.onAccent }}>
                      Guardar
                    </Txt>
                  )}
                </Pressable>
              </View>
              {check.msg ? <Txt variant="caption">{check.msg}</Txt> : null}
            </View>
          ) : null}
          <Segment
            label="Habla cada"
            options={[
              { value: 1, label: '1 canción' },
              { value: 2, label: '2' },
              { value: 3, label: '3' },
              { value: 5, label: '5' },
            ]}
            value={s.aiHostEvery}
            onChange={(v) => s.set({ aiHostEvery: v })}
          />
          <Segment
            label="Estilo"
            options={[
              { value: 'radio', label: 'Radio' },
              { value: 'calm', label: 'Nocturno' },
              { value: 'facts', label: 'Datos' },
            ]}
            value={s.aiHostStyle}
            onChange={(v) => s.set({ aiHostStyle: v })}
          />
        </>
      ) : null}
    </>
  );
}

function Toggle({
  label,
  detail,
  value,
  onChange,
}: {
  label: string;
  detail?: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong">{label}</Txt>
        {detail ? <Txt variant="caption">{detail}</Txt> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.accent, false: colors.surface3 }}
        thumbColor={colors.text}
        accessibilityLabel={label}
      />
    </View>
  );
}

function Choice({
  label,
  detail,
  selected,
  onPress,
  swatch,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  onPress: () => void;
  swatch?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={styles.row}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
    >
      {swatch ? <View style={[styles.swatch, { backgroundColor: swatch }]} /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong" style={selected && { color: colors.accent }}>
          {label}
        </Txt>
        {detail ? <Txt variant="caption">{detail}</Txt> : null}
      </View>
      <Icon
        name={selected ? 'check-circle' : 'music-circle-outline'}
        color={selected ? colors.accent : colors.surface3}
      />
    </Pressable>
  );
}

function Segment<T extends number | string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={[styles.row, { flexDirection: 'column', alignItems: 'stretch', gap: 8 }]}>
      <Txt variant="bodyStrong">{label}</Txt>
      <View style={styles.segment} accessibilityRole="radiogroup">
        {options.map((o) => (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            style={[styles.segItem, value === o.value && { backgroundColor: colors.accentSoft }]}
            accessibilityRole="radio"
            accessibilityState={{ checked: value === o.value }}
          >
            <Txt variant="caption" style={value === o.value && { color: colors.accent }}>
              {o.label}
            </Txt>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function hslHex(h: number, sat = 0.78, l = 0.58): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return (
    '#' +
    [f(0), f(8), f(4)]
      .map((x) =>
        Math.round(x * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

const HUES = Array.from({ length: 13 }, (_, i) => hslHex(i * 30));

/** Tap or drag along the strip to pick any hue for the accent. */
function HuePicker({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const [w, setW] = useState(1);
  const pick = (x: number) => onChange(hslHex(Math.max(0, Math.min(359, (x / w) * 360))));
  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(e) => pick(e.nativeEvent.locationX)}
      onResponderMove={(e) => pick(e.nativeEvent.locationX)}
      accessibilityRole="adjustable"
      accessibilityLabel="Color personalizado"
      style={styles.hueWrap}
    >
      <LinearGradient
        colors={HUES as [string, string, ...string[]]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={styles.hue}
      />
      <View pointerEvents="none" style={[styles.hueValue, { backgroundColor: value }]} />
    </View>
  );
}

export default function Settings() {
  useAccent();
  const s = useSettings();
  const skinList = useSkinList();
  const mine =
    s.cassetteSkinMode === 'fixed'
      ? skinList.find((sk) => sk.id === s.cassetteSkin && !isBuiltinSkin(sk.id))
      : undefined;
  const discord = useDiscordStatus();
  const lastScan = useLibrary((x) => x.lastScan);
  const count = useLibrary((x) => Object.keys(x.tracks).length);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Ajustes" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 48 }}>
        <Section title="PERSONALIZACIÓN">
          <View style={[styles.row, { flexDirection: 'column', alignItems: 'stretch', gap: 12 }]}>
            <View style={{ gap: 2 }}>
              <Txt variant="bodyStrong">Color principal</Txt>
              <Txt variant="caption">Botones, barras de progreso y detalles de toda la app.</Txt>
            </View>
            <View style={styles.swatches}>
              {ACCENTS.map((a) => (
                <Pressable
                  key={a.hex}
                  onPress={() => s.set({ accent: a.hex })}
                  style={[styles.accentDot, { backgroundColor: a.hex }, s.accent === a.hex && styles.accentDotOn]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: s.accent === a.hex }}
                  accessibilityLabel={a.name}
                >
                  {s.accent === a.hex ? <Icon name="check" size={18} color={colors.onAccent} /> : null}
                </Pressable>
              ))}
            </View>
            <HuePicker value={s.accent} onChange={(hex) => s.set({ accent: hex })} />
          </View>
          <View style={[styles.row, { flexDirection: 'column', alignItems: 'stretch', gap: 8 }]}>
            <Txt variant="bodyStrong">Estilo</Txt>
            <View style={styles.segment} accessibilityRole="radiogroup">
              {STYLES.map((o) => (
                <Pressable
                  key={o.value}
                  onPress={() => confirmStyle(o.value)}
                  style={[styles.segItem, appStyle === o.value && { backgroundColor: colors.accentSoft }]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: appStyle === o.value }}
                >
                  <Txt variant="caption" style={appStyle === o.value && { color: colors.accent }}>
                    {o.label}
                  </Txt>
                </Pressable>
              ))}
            </View>
            <Txt variant="caption">
              {STYLES.find((x) => x.value === appStyle)?.detail} Al cambiarlo, Quartz se reinicia.
            </Txt>
          </View>
          <Toggle
            label="AmbientShare"
            detail="El reproductor toma los colores de la portada y los muestra como un fondo translúcido en movimiento."
            value={s.ambientShare}
            onChange={(v) => s.set({ ambientShare: v })}
          />
          <Segment
            label="Forma de la carátula"
            options={[
              { value: 'square', label: 'Cuadrada' },
              { value: 'rounded', label: 'Redondeada' },
              { value: 'round', label: 'Círculo' },
            ]}
            value={s.coverShape}
            onChange={(v) => s.set({ coverShape: v })}
          />
          <Toggle
            label="Listas en Biblioteca"
            detail="El carrusel de tus listas en Biblioteca."
            value={s.homePlaylists}
            onChange={(v) => s.set({ homePlaylists: v })}
          />
          <Toggle
            label="Escuchado recientemente"
            detail="La fila de canciones recientes en Inicio."
            value={s.homeRecent}
            onChange={(v) => s.set({ homeRecent: v })}
          />
        </Section>

        <Section title="ACCESO RÁPIDO DEL REPRODUCTOR">
          {MODES.map((m) => (
            <Toggle
              key={m.id}
              label={m.label}
              value={s.quickModes.includes(m.id)}
              onChange={(on) => {
                const next = on ? [...s.quickModes, m.id] : s.quickModes.filter((q) => q !== m.id);
                s.set({ quickModes: MODES.map((x) => x.id).filter((id) => next.includes(id)) });
              }}
            />
          ))}
        </Section>

        <Section title="SONIDO">
          <Pressable style={styles.row} onPress={() => router.push('/audio-engine')} accessibilityRole="button">
            <Icon name="chip" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Motor y salida de audio</Txt>
              <Txt variant="caption">Salida, Hi-Res, búfer, mono, otras apps y auriculares</Txt>
            </View>
            <Icon name="chevron-right" color={colors.textMute} />
          </Pressable>
          <Pressable style={styles.row} onPress={() => router.push('/equalizer')} accessibilityRole="button">
            <Icon name="tune-vertical" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Ecualizador</Txt>
              <Txt variant="caption">10 bandas, preamplificador y presets</Txt>
            </View>
            <Icon name="chevron-right" color={colors.textMute} />
          </Pressable>
        </Section>

        <Section title="LOCUTOR CON IA">
          <AiHostSettings />
        </Section>

        <Section title="REPRODUCTOR">
          <Toggle
            label="Cambiar al visualizador al reproducir"
            detail="Al empezar una canción, el reproductor abre el último visualizador que usaste."
            value={s.autoVisualizer}
            onChange={(v) => s.set({ autoVisualizer: v })}
          />
          <Toggle
            label="Mantener pantalla encendida"
            detail="Solo mientras un visualizador está a la vista."
            value={s.keepAwake}
            onChange={(v) => s.set({ keepAwake: v })}
          />
        </Section>

        <Section title="FUNDIDOS">
          <Segment<number>
            label="Fundido entre canciones"
            options={[
              { value: 0, label: 'No' },
              { value: 2, label: '2 s' },
              { value: 4, label: '4 s' },
              { value: 8, label: '8 s' },
            ]}
            value={s.fadeSeconds ?? 0}
            onChange={(v) => s.set({ fadeSeconds: v })}
          />
          <View style={styles.dlQualityInfo}>
            <Txt variant="caption" style={{ color: colors.textDim }}>
              El final de cada canción baja suavemente y la siguiente entra subiendo. No gasta batería extra.
            </Txt>
          </View>
          <Toggle
            label="Fundido al pausar y reanudar"
            detail="Pausa y Play bajan y suben el volumen en un instante en vez de cortar."
            value={s.fadeOnPause ?? false}
            onChange={(v) => s.set({ fadeOnPause: v })}
          />
        </Section>

        <Section title="BARRAS Y MEDIDORES">
          <Segment
            label="Número de barras"
            options={[24, 32, 48, 64].map((n) => ({ value: n, label: String(n) }))}
            value={s.barCount}
            onChange={(n) => s.set({ barCount: n as 24 | 32 | 48 | 64 })}
          />
          <Segment
            label="Sensibilidad"
            options={[
              { value: 0.7, label: 'Baja' },
              { value: 1, label: 'Normal' },
              { value: 1.3, label: 'Alta' },
              { value: 1.6, label: 'Máx.' },
            ]}
            value={s.sensitivity}
            onChange={(n) => s.set({ sensitivity: n })}
          />
          <View style={styles.row}>
            <Txt variant="bodyStrong" style={{ flex: 1 }}>
              Colores
            </Txt>
          </View>
          <View style={styles.palettes}>
            {(Object.keys(PALETTES) as PaletteId[]).map((id) => (
              <Pressable
                key={id}
                onPress={() => s.set({ palette: id })}
                style={[styles.palette, s.palette === id && { borderColor: colors.accent }]}
                accessibilityRole="radio"
                accessibilityState={{ checked: s.palette === id }}
                accessibilityLabel={PALETTES[id].name}
              >
                <LinearGradient
                  colors={PALETTES[id].colors}
                  start={{ x: 0, y: 1 }}
                  end={{ x: 0, y: 0 }}
                  style={styles.paletteSwatch}
                />
                <Txt variant="caption" numberOfLines={1}>
                  {PALETTES[id].name}
                </Txt>
              </Pressable>
            ))}
          </View>
          <Toggle
            label="Mantener picos"
            detail="Marcas que caen despacio sobre cada barra."
            value={s.peakHold}
            onChange={(v) => s.set({ peakHold: v })}
          />
        </Section>

        <Section title="LETRAS">
          <Toggle
            label="Buscar letras en internet"
            detail="Si el archivo no trae letra, se busca en internet."
            value={s.onlineLyrics}
            onChange={(v) => s.set({ onlineLyrics: v })}
          />
          <Segment
            label="Tamaño del texto"
            options={[
              { value: 'small', label: 'Pequeño' },
              { value: 'normal', label: 'Normal' },
              { value: 'large', label: 'Grande' },
            ]}
            value={s.lyricsSize}
            onChange={(v) => s.set({ lyricsSize: v })}
          />
        </Section>

        <Section title="PORTADAS Y ARTISTAS EN MOVIMIENTO">
          <Toggle
            label="Portadas animadas y vídeos de artistas"
            detail="Muestra portadas animadas en álbumes y reproductor, y cabeceras cinematográficas en artistas cuando están disponibles."
            value={s.motionArt}
            onChange={(v) => s.set({ motionArt: v })}
          />
          <Segment<CanvasQuality>
            label="Calidad del Canvas"
            options={(Object.keys(CANVAS_QUALITY) as CanvasQuality[]).map((q) => ({
              value: q,
              label: CANVAS_QUALITY[q].label,
            }))}
            value={s.canvasQuality ?? 'balanced'}
            onChange={(q) => s.set({ canvasQuality: q })}
          />
          <View style={styles.dlQualityInfo}>
            <Txt variant="caption" style={{ color: colors.textDim }}>
              {CANVAS_QUALITY[s.canvasQuality ?? 'balanced'].detail}. Cada Canvas se guarda en el teléfono tras verlo
              una vez, y el de la siguiente canción se prepara antes de que suene.
            </Txt>
          </View>
        </Section>

        <Section title="DISCORD">
          <Toggle
            label="Mostrar lo que escuchas"
            detail={`${DISCORD_STATUS[discord.status]}${discord.status === 'error' && discord.message ? ` (${discord.message})` : ''}`}
            value={s.discordPresence}
            onChange={(v) => s.set({ discordPresence: v })}
          />
          {s.discordPresence ? (
            <Toggle
              label="Sala abierta"
              detail="Cuando estás en una sala, tu estado muestra «Unirse a escuchar juntos» para que tus amigos entren con un toque."
              value={s.discordRoomInvite}
              onChange={(v) => s.set({ discordRoomInvite: v })}
            />
          ) : null}
        </Section>

        <Section title="CASSETTE">
          <Choice
            label="Según la calidad del archivo"
            detail="Hi-Res → Type IV · Sin pérdida → Type II · Comprimido → Type I"
            selected={s.cassetteSkinMode === 'auto'}
            onPress={() => s.set({ cassetteSkinMode: 'auto' })}
          />
          <View style={styles.skins}>
            {skinList.map((sk) => {
              const id = sk.id;
              const on = s.cassetteSkinMode === 'fixed' && s.cassetteSkin === id;
              const [name, type] = sk.name.split(' · ');
              return (
                <Pressable
                  key={id}
                  onPress={() => s.set({ cassetteSkinMode: 'fixed', cassetteSkin: id })}
                  onLongPress={() =>
                    id.startsWith('custom_') && router.push({ pathname: '/cassette-maker', params: { id } })
                  }
                  style={[styles.skin, on && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={sk.name}
                >
                  <LinearGradient
                    colors={[sk.shellLight, sk.shell]}
                    style={styles.skinShell}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                  >
                    <View style={[styles.skinLabel, { backgroundColor: sk.paper }]}>
                      <LinearGradient
                        colors={sk.stripe}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 0 }}
                        style={styles.skinStripe}
                      />
                    </View>
                  </LinearGradient>
                  <View style={{ flex: 1 }}>
                    <Txt variant="bodyStrong" numberOfLines={1} style={on && { color: colors.accent }}>
                      {name}
                    </Txt>
                    <Txt variant="caption" numberOfLines={1} style={{ fontSize: 11 }}>
                      {type}
                    </Txt>
                  </View>
                </Pressable>
              );
            })}
          </View>
          {mine ? (
            <Pressable
              style={styles.row}
              onPress={() => router.push({ pathname: '/cassette-maker', params: { id: mine.id } })}
              accessibilityRole="button"
            >
              <Icon name="pencil-outline" color={colors.accent} />
              <View style={{ flex: 1, gap: 2 }}>
                <Txt variant="bodyStrong">Editar “{mine.name}”</Txt>
                <Txt variant="caption">Cambia el cassette que estás usando sin crear otro.</Txt>
              </View>
              <Icon name="chevron-right" color={colors.textMute} />
            </Pressable>
          ) : null}
          <Pressable style={styles.row} onPress={() => router.push('/cassette-maker')} accessibilityRole="button">
            <Icon name="palette-outline" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Crea tu cassette</Txt>
              <Txt variant="caption">
                Uno nuevo con colores, degradados y stickers. Mantén pulsado uno tuyo para editarlo.
              </Txt>
            </View>
            <Icon name="chevron-right" color={colors.textMute} />
          </Pressable>
          <Toggle
            label="Etiqueta escrita a mano"
            value={s.handwrittenLabel}
            onChange={(v) => s.set({ handwrittenLabel: v })}
          />
          <Toggle
            label="Pantalla siempre activa"
            detail="Tras un rato sin tocar la pantalla, el cassette pasa a un modo atenuado sobre negro con la hora, como un always on display. Mantiene la pantalla encendida y mueve el contenido cada minuto para no marcar el panel. Toca para salir."
            value={s.cassetteAod}
            onChange={(v) => s.set({ cassetteAod: v })}
          />
          {s.cassetteAod ? (
            <Segment
              label="Activar tras"
              options={[
                { value: 10, label: '10 s' },
                { value: 30, label: '30 s' },
                { value: 60, label: '1 min' },
              ]}
              value={s.cassetteAodDelay}
              onChange={(n) => s.set({ cassetteAodDelay: n as 10 | 30 | 60 })}
            />
          ) : null}
        </Section>

        <Section title="DESCARGAS (YOUTUBE)">
          <Segment<YtDownloadQuality>
            label="Calidad de descarga"
            options={[
              { value: 'best', label: 'Máxima' },
              { value: 'high', label: 'Alta' },
              { value: 'normal', label: 'Estándar' },
            ]}
            value={s.ytDownloadQuality ?? 'best'}
            onChange={(q) => s.set({ ytDownloadQuality: q })}
          />
          <View style={styles.dlQualityInfo}>
            <Txt variant="caption" style={{ color: colors.textDim }}>
              {s.ytDownloadQuality === 'normal'
                ? 'AAC 128 kbps (.m4a) — Archivo más ligero y máxima compatibilidad.'
                : s.ytDownloadQuality === 'high'
                  ? 'Opus ~160 kbps (.opus) — Alta fidelidad con compresión eficiente.'
                  : 'Opus hasta ~256 kbps (.opus) — La máxima calidad disponible sin pérdida adicional.'}
            </Txt>
            <Txt variant="caption" style={{ color: colors.textMute, fontSize: 11 }}>
              Las canciones descargadas se guardan en tu biblioteca local (Documents/Music/YouTube) y se pueden escuchar
              sin conexión.
            </Txt>
          </View>
          <Toggle
            label="Descargar con Canvas"
            detail={
              s.motionArt
                ? 'Guarda también el Canvas de cada canción que descargues, para verlo sin conexión. Ocupa unos pocos MB por canción. Al activarlo se buscan también los de las canciones que ya descargaste.'
                : 'Necesita activar «Portadas animadas y vídeos de artistas» en esta misma pantalla.'
            }
            value={s.canvasWithDownloads ?? false}
            onChange={(v) => {
              s.set({ canvasWithDownloads: v, ...(v ? { motionArt: true } : null) });
              if (v) {
                const n = saveMissingCanvases(downloadedTracks());
                if (n) useUI.getState().showToast(`Guardando el Canvas de ${n} canciones descargadas…`);
              }
            }}
          />
        </Section>

        <Section title="BIBLIOTECA">
          <Toggle
            label="Buscar música nueva al abrir"
            detail="Comprobación rápida y silenciosa; solo se leen los archivos nuevos. En Android también detecta cambios en segundo plano."
            value={s.scanOnLaunch}
            onChange={(v) => s.set({ scanOnLaunch: v })}
          />
          <Toggle
            label="Ignorar audios cortos"
            detail="Oculta clips de menos de 30 s (tonos, notas de voz)."
            value={s.skipShortClips}
            onChange={(v) => s.set({ skipShortClips: v })}
          />
          <Pressable style={styles.row} onPress={() => void scanLibrary({ manual: true })} accessibilityRole="button">
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Volver a escanear</Txt>
              <Txt variant="caption">
                {count} canciones{lastScan ? ` · último escaneo ${new Date(lastScan).toLocaleString()}` : ''}
              </Txt>
            </View>
            <Icon name="refresh" color={colors.accent} />
          </Pressable>
        </Section>

        <Section title="COPIA DE SEGURIDAD">
          <Pressable style={styles.row} onPress={() => void exportBackup()} accessibilityRole="button">
            <Icon name="cloud-upload-outline" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Crear copia de seguridad</Txt>
              <Txt variant="caption">
                Biblioteca, listas, favoritas, historial, ecualizador, podcasts y ajustes en un archivo. Guárdalo en
                Drive o donde quieras.
              </Txt>
            </View>
          </Pressable>
          <Pressable style={styles.row} onPress={() => void importBackup()} accessibilityRole="button">
            <Icon name="backup-restore" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Restaurar copia</Txt>
              <Txt variant="caption">
                Reemplaza lo de este teléfono por lo de la copia. Las imágenes propias no se incluyen.
              </Txt>
            </View>
          </Pressable>
          <Pressable style={styles.row} onPress={() => void exportPlaylistsCsv()} accessibilityRole="button">
            <Icon name="file-delimited-outline" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Exportar todas las listas a CSV</Txt>
              <Txt variant="caption">Para hojas de cálculo o para pasarlas a otro servicio.</Txt>
            </View>
          </Pressable>
        </Section>

        <Section title="GENERAL">
          <Toggle label="Respuesta háptica" value={s.haptics} onChange={(v) => s.set({ haptics: v })} />
          <UpdateRow />
          <Pressable style={styles.row} onPress={() => router.push('/about')} accessibilityRole="button">
            <Icon name="shield-lock-outline" color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">Privacidad, usos y créditos</Txt>
              <Txt variant="caption">Cómo funcionan las funciones en línea y condiciones</Txt>
            </View>
            <Icon name="chevron-right" color={colors.textMute} />
          </Pressable>
        </Section>

        <View style={styles.thanks}>
          <Image source={require('../../assets/images/thanks-cat.png')} style={styles.cat} contentFit="contain" />
          <Txt variant="title" style={{ textAlign: 'center' }}>
            Gracias por utilizar Quartz
          </Txt>
          <View style={styles.brandRow}>
            <Image
              source={require('../../assets/images/logo-mark.png')}
              style={{ width: 16, height: 19 }}
              tintColor={colors.accent}
              contentFit="contain"
            />
            <Txt variant="label">QUARTZ {Constants.expoConfig?.version ?? ''}</Txt>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

/** "Actualizaciones": the installed version and a check on demand (src/lib/appUpdate.ts). */
function UpdateRow() {
  const status = useAppUpdate((u) => u.status);
  const info = useAppUpdate((u) => u.info);
  const error = useAppUpdate((u) => u.error);
  const available = (status === 'available' || status === 'downloading' || status === 'ready') && info;
  const detail = available
    ? `Quartz ${info.version} está lista para instalar`
    : status === 'checking'
      ? 'Buscando…'
      : status === 'latest'
        ? `Tienes la última versión (${installedVersion()})`
        : status === 'error'
          ? `No se pudo revisar: ${error}`
          : `Versión ${installedVersion() || Constants.expoConfig?.version || ''} · se revisa sola`;
  return (
    <Pressable
      style={styles.row}
      onPress={() => (available ? openUpdateSheet() : void checkForUpdate(true))}
      accessibilityRole="button"
    >
      <Icon name={available ? 'cellphone-arrow-down' : 'update'} color={colors.accent} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong">{available ? 'Actualización disponible' : 'Buscar actualizaciones'}</Txt>
        <Txt variant="caption">{detail}</Txt>
      </View>
      {status === 'checking' ? (
        <ActivityIndicator color={colors.accent} size="small" />
      ) : (
        <Icon name="chevron-right" color={colors.textMute} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  keyInput: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: colors.surface2,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 15,
  },
  keyBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, overflow: 'hidden', ...glassEdge },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  swatch: { width: 18, height: 18, borderRadius: 4 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  accentDot: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  accentDotOn: { borderWidth: 3, borderColor: colors.text },
  hueWrap: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hue: { flex: 1, height: 28, borderRadius: 14 },
  hueValue: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: colors.text },
  thanks: { alignItems: 'center', gap: 10, paddingTop: 16, paddingBottom: 24 },
  cat: { width: 220, height: 216 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  skins: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    padding: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  skin: {
    width: '48%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 8,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'transparent',
    backgroundColor: colors.surface2,
  },
  skinShell: { width: 44, height: 28, borderRadius: 4, padding: 3 },
  skinLabel: { flex: 1, borderRadius: 2, justifyContent: 'center', paddingHorizontal: 2 },
  skinStripe: { height: 6, borderRadius: 1 },
  segment: { flexDirection: 'row', backgroundColor: colors.surface2, borderRadius: 10, padding: 3 },
  segItem: { flex: 1, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  palettes: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    padding: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  palette: {
    width: '31%',
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: 'transparent',
    backgroundColor: colors.surface2,
    padding: 8,
    gap: 6,
  },
  paletteSwatch: { height: 26, borderRadius: 6 },
  dlQualityInfo: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 4,
    backgroundColor: colors.surface2,
  },
});
