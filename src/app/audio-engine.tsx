/**
 * Motor y salida de audio: a dónde va el sonido y cómo lo prepara Quartz,
 * al estilo de los ajustes de audio de VLC o Poweramp.
 */
import { type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { router } from 'expo-router';
import { useBitPerfect } from '@/audio/bitPerfect';
import {
  routeFormat,
  routeHiRes,
  routeIcon,
  routeKindLabel,
  routeName,
  routeQualityNote,
  useAudioRoute,
} from '@/audio/route';
import { Icon, type IconName } from '@/components/ui/Icon';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Txt } from '@/components/ui/Txt';
import { khz } from '@/library/types';
import { useSettings } from '@/store/settings';
import { flushPersisted } from '@/store/storage';
import { useUI } from '@/store/ui';
import { colors, glassEdge, radius } from '@/theme';
import { AppUpdateModule } from '../../modules/app-update';
import { AudioRouteModule } from '../../modules/audio-route';

/** What the player was built with: options that only apply on the next start. */
const atLaunch = (() => {
  const s = useSettings.getState();
  return { floatOutput: s.floatOutput, audioBuffer: s.audioBuffer };
})();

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

function Toggle({
  icon,
  label,
  detail,
  value,
  onChange,
}: {
  icon: IconName;
  label: string;
  detail?: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={styles.row}>
      <Icon name={icon} size={21} color={value ? colors.accent : colors.textDim} />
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

function Segment<T extends string>({
  label,
  detail,
  options,
  value,
  onChange,
}: {
  label: string;
  detail?: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={[styles.row, { flexDirection: 'column', alignItems: 'stretch', gap: 8 }]}>
      <View style={{ gap: 2 }}>
        <Txt variant="bodyStrong">{label}</Txt>
        {detail ? <Txt variant="caption">{detail}</Txt> : null}
      </View>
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

function LinkRow({
  icon,
  label,
  detail,
  onPress,
}: {
  icon: IconName;
  label: string;
  detail?: string;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.row} onPress={onPress} accessibilityRole="button">
      <Icon name={icon} size={21} color={colors.accent} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong">{label}</Txt>
        {detail ? <Txt variant="caption">{detail}</Txt> : null}
      </View>
      <Icon name="chevron-right" color={colors.textMute} />
    </Pressable>
  );
}

function OutputCard() {
  const route = useAudioRoute((s) => s.route);
  const bitPerfect = useSettings((s) => s.bitPerfect);
  const { supported, active } = useBitPerfect();
  if (!route) {
    return (
      <View style={styles.row}>
        <Txt variant="caption">No se pudo leer la salida de audio de este teléfono.</Txt>
      </View>
    );
  }
  const rates = route.supportedRates.filter((r) => r > 0);
  const hiRes = routeHiRes(route);
  const note = routeQualityNote(route);
  return (
    <>
      <View style={styles.row}>
        <View style={styles.outIcon}>
          <Icon name={routeIcon(route)} size={24} color={colors.accent} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="bodyStrong" numberOfLines={1}>
            {routeName(route)}
          </Txt>
          <Txt variant="caption" numberOfLines={2}>
            {[routeKindLabel(route), routeFormat(route)].filter(Boolean).join(' · ')}
          </Txt>
        </View>
        {hiRes ? (
          <View style={styles.badge}>
            <Txt variant="caption" style={{ color: colors.accent, fontSize: 11 }}>
              Hi-Res
            </Txt>
          </View>
        ) : null}
      </View>
      {note ? (
        <View style={styles.row}>
          <Icon
            name={hiRes ? 'check-decagram' : 'information-outline'}
            size={21}
            color={hiRes ? colors.accent : colors.textDim}
          />
          <Txt variant="caption" style={{ flex: 1 }}>
            {note}
          </Txt>
        </View>
      ) : null}
      {rates.length > 1 && route.kind !== 'speaker' ? (
        <View style={styles.row}>
          <Icon name="sine-wave" size={21} color={colors.textDim} />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="bodyStrong">Frecuencias del dispositivo</Txt>
            <Txt variant="caption">{rates.map((r) => khz(r)).join(' · ')}</Txt>
          </View>
        </View>
      ) : null}
      <LinkRow
        icon="swap-horizontal"
        label="Cambiar de salida"
        detail="Altavoz, auriculares, Bluetooth, USB o un dispositivo cercano"
        onPress={() => AudioRouteModule.showOutputSwitcher()}
      />
      {supported ? (
        <Toggle
          icon="usb-port"
          label="Bit-perfect al DAC USB"
          detail={
            bitPerfect && active
              ? `Sin mezclador ni remuestreo de Android · ${active.replace(':', ' · ')}. El volumen se controla en el DAC.`
              : 'El audio llega al DAC tal cual, sin que Android lo mezcle ni lo remuestree.'
          }
          value={bitPerfect}
          onChange={(v) => useSettings.getState().set({ bitPerfect: v })}
        />
      ) : null}
    </>
  );
}

export default function AudioEngineScreen() {
  const s = useSettings();
  const needsRestart = s.floatOutput !== atLaunch.floatOutput || s.audioBuffer !== atLaunch.audioBuffer;

  const restart = () =>
    useUI.getState().askConfirm({
      title: 'Reiniciar el motor de audio',
      message: 'Quartz se reiniciará para aplicar los cambios. La música se detendrá un momento.',
      confirmLabel: 'Reiniciar',
      icon: 'restart',
      onConfirm: () => {
        flushPersisted();
        setTimeout(() => AppUpdateModule?.restart(), 500);
      },
    });

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Motor y salida" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 48 }}>
        <Section title="SALIDA">
          <OutputCard />
        </Section>

        <Section title="MOTOR">
          <View style={styles.row}>
            <Icon name="chip" size={21} color={colors.textDim} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="bodyStrong">ExoPlayer (Media3) · AudioTrack</Txt>
              <Txt variant="caption">
                Decodifica FLAC, ALAC, WAV, Opus, AAC y MP3 en el teléfono, hasta 32 bits y 384 kHz.
              </Txt>
            </View>
          </View>
          <Toggle
            icon="waveform"
            label="Salida Hi-Res de 32 bits"
            detail="Los archivos de 24 y 32 bits llegan al dispositivo en coma flotante, sin reducirse a 16 bits. En esos archivos no se aplican los efectos ni los fundidos."
            value={s.floatOutput}
            onChange={(v) => s.set({ floatOutput: v })}
          />
          <Segment
            label="Búfer"
            detail="Corto empieza antes y usa menos memoria; largo aguanta mejor una conexión inestable."
            options={[
              { value: 'short', label: 'Corto' },
              { value: 'normal', label: 'Normal' },
              { value: 'long', label: 'Largo' },
            ]}
            value={s.audioBuffer}
            onChange={(v) => s.set({ audioBuffer: v })}
          />
          {needsRestart ? (
            <Pressable style={styles.row} onPress={restart} accessibilityRole="button">
              <Icon name="restart" size={21} color={colors.accent} />
              <View style={{ flex: 1, gap: 2 }}>
                <Txt variant="bodyStrong" style={{ color: colors.accent }}>
                  Reiniciar para aplicar
                </Txt>
                <Txt variant="caption">La salida y el búfer se aplican al volver a abrir Quartz.</Txt>
              </View>
            </Pressable>
          ) : null}
        </Section>

        <Section title="PROCESAMIENTO">
          <Toggle
            icon="speaker"
            label="Audio mono"
            detail="Mezcla los dos canales en uno: útil con un solo auricular."
            value={s.monoAudio}
            onChange={(v) => s.set({ monoAudio: v })}
          />
          <Toggle
            icon="debug-step-over"
            label="Saltar silencios"
            detail="Se salta los tramos en silencio, como los finales largos o las pistas ocultas."
            value={s.skipSilence}
            onChange={(v) => s.set({ skipSilence: v })}
          />
          <LinkRow
            icon="tune-vertical"
            label="Ecualizador"
            detail="10 bandas, preamplificador, balance y nivelación de volumen"
            onPress={() => router.push('/equalizer')}
          />
        </Section>

        <Section title="OTRAS APPS Y AURICULARES">
          <Segment
            label="Cuando otra app suena"
            detail="Una notificación, un mensaje de voz o el GPS."
            options={[
              { value: 'pause', label: 'Pausar' },
              { value: 'duck', label: 'Bajar volumen' },
              { value: 'mix', label: 'Seguir sonando' },
            ]}
            value={s.audioFocus}
            onChange={(v) => s.set({ audioFocus: v })}
          />
          <Toggle
            icon="headphones-off"
            label="Pausar al desconectar"
            detail="La música se detiene al quitar los auriculares, para que no suene por el altavoz."
            value={s.pauseOnUnplug}
            onChange={(v) => s.set({ pauseOnUnplug: v })}
          />
          <Toggle
            icon="headphones"
            label="Reanudar al conectar"
            detail="Si se pausó al desconectarlos, sigue sonando al volver a conectarlos."
            value={s.resumeOnConnect}
            onChange={(v) => s.set({ resumeOnConnect: v })}
          />
        </Section>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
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
  segment: { flexDirection: 'row', backgroundColor: colors.surface2, borderRadius: 10, padding: 3 },
  segItem: { flex: 1, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  outIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.accentSoft },
});
