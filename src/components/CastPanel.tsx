import { useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { castAvailable, connect, endCast, scanDevices, setCastVolume, stopScan, useCast } from '@/cast';
import { tap } from '@/lib/haptics';
import { colors, fonts, radius } from '@/theme';
import { Icon } from './ui/Icon';
import { Txt } from './ui/Txt';

const STEPS = [0, 0.2, 0.4, 0.6, 0.8, 1];

/** "Enviar a": Chromecast y dispositivos DLNA de la red, con volumen del dispositivo. */
export function CastPanel() {
  const { devices, scanning, target, status, volume } = useCast();

  useEffect(() => {
    if (!castAvailable) return;
    void scanDevices();
    return () => stopScan();
  }, []);

  if (!castAvailable) return null;

  return (
    <View style={{ gap: 8 }}>
      <View style={styles.headRow}>
        <Txt style={styles.overline}>ENVIAR A OTRO DISPOSITIVO</Txt>
        {scanning ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : (
          <Pressable
            onPress={() => (tap('select'), void scanDevices())}
            hitSlop={10}
            accessibilityLabel="Buscar otra vez"
          >
            <Icon name="refresh" size={18} color={colors.textDim} />
          </Pressable>
        )}
      </View>

      {target ? (
        <View style={styles.active}>
          <Icon
            name={target.kind === 'chromecast' ? 'cast-connected' : 'television-play'}
            size={22}
            color={colors.accent}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="bodyStrong" numberOfLines={1}>
              {target.name}
            </Txt>
            <Txt variant="caption">{status === 'connecting' ? 'Conectando…' : 'Sonando en este dispositivo'}</Txt>
          </View>
          <Pressable
            onPress={() => (tap('select'), endCast())}
            style={styles.stop}
            accessibilityRole="button"
            accessibilityLabel="Dejar de enviar"
          >
            <Txt variant="caption" style={{ color: colors.text }}>
              Desconectar
            </Txt>
          </Pressable>
        </View>
      ) : null}

      {target && status === 'connected' ? (
        <View style={styles.volume} accessibilityLabel="Volumen del dispositivo">
          <Icon name="volume-low" size={18} color={colors.textDim} />
          {STEPS.map((v) => (
            <Pressable
              key={v}
              onPress={() => (tap('select'), setCastVolume(v))}
              style={[styles.step, { backgroundColor: v <= volume ? colors.accent : colors.surface3 }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Volumen ${Math.round(v * 100)} %`}
            />
          ))}
          <Icon name="volume-high" size={18} color={colors.textDim} />
        </View>
      ) : null}

      {devices
        .filter((d) => d.id !== target?.id)
        .map((d) => (
          <Pressable
            key={`${d.kind}:${d.id}`}
            onPress={() => (tap('select'), connect(d))}
            style={({ pressed }) => [styles.device, pressed && { backgroundColor: colors.surface3 }]}
            accessibilityRole="button"
            accessibilityLabel={`Enviar a ${d.name}`}
          >
            <Icon name={d.kind === 'chromecast' ? 'cast' : 'television'} size={20} color={colors.accent} />
            <View style={{ flex: 1, gap: 1 }}>
              <Txt variant="bodyStrong" numberOfLines={1}>
                {d.name}
              </Txt>
              <Txt variant="caption" numberOfLines={1}>
                {d.kind === 'chromecast' ? 'Google Cast' : `DLNA · ${d.detail}`}
              </Txt>
            </View>
          </Pressable>
        ))}

      {!scanning && !devices.length && !target ? (
        <Txt variant="caption" style={{ lineHeight: 18 }}>
          No encontramos dispositivos. El teléfono y el televisor o altavoz deben estar en la misma red Wi-Fi.
        </Txt>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overline: { fontFamily: fonts.condensed, fontSize: 11, letterSpacing: 1.2, color: colors.textMute },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  device: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.surface2,
  },
  active: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
  },
  stop: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.surface3 },
  volume: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4 },
  step: { flex: 1, height: 8, borderRadius: 4 },
});
