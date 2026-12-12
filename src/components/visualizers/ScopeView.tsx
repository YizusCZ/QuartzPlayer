/**
 * Phosphor-style scope: a stereo goniometer (M/S Lissajous, the classic
 * studio phase meter) above a time-domain trace, with short persistence.
 */
import { BlurMask, Canvas, Circle, Group, Path, RoundedRect, Skia } from '@shopify/react-native-skia';
import { useDerivedValue, useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { WAVE_POINTS, waveL, waveR } from '@/audio/analyzer';
import { useVisualizerColors } from '@/lib/useVisualizerColors';
import { useSettings } from '@/store/settings';

/** Classic green phosphor, unless the bars follow the cover. */
const GREEN = '#7CFFB2';

type Props = { width: number; height: number };

export function ScopeView({ width, height }: Props) {
  const fromCover = useSettings((s) => s.palette === 'cover');
  const tip = useVisualizerColors()[2];
  const PHOSPHOR = fromCover ? tip : GREEN;
  const pad = 20;
  const portrait = height > width;
  const size = Math.min(width - pad * 2, (portrait ? height * 0.62 : height) - pad * 2);
  const gx = portrait ? width / 2 : pad + size / 2;
  const gy = pad + size / 2;
  const tx = portrait ? pad : pad * 2 + size;
  const ty = portrait ? pad * 2 + size : pad;
  const tw = portrait ? width - pad * 2 : width - tx - pad;
  const th = portrait ? height - ty - pad : height - pad * 2;

  // Previous frames for phosphor persistence: [latest, 1 ago, 2 ago] as (L, R) pairs.
  const frames = useSharedValue<[number[], number[]][]>([]);
  useFrameCallback(() => {
    'worklet';
    const l = waveL.value;
    const f = frames.value;
    if (f[0]?.[0] !== l) frames.value = [[l, waveR.value] as [number[], number[]], ...f].slice(0, 3);
  });

  const lissajous = (l: number[], r: number[]) => {
    'worklet';
    const b = Skia.PathBuilder.Make();
    const n = Math.min(l.length, r.length, WAVE_POINTS);
    if (n < 2) return b.build();
    // Android's Visualizer is mono (right = left): M/S would collapse into a vertical line,
    // so there each sample is plotted against one a few steps later (a phase portrait).
    let diff = 0;
    for (let i = 0; i < n; i += 16) diff += Math.abs(l[i] - r[i]);
    const mono = diff < 1e-3;
    // The signal arrives auto-gained near full scale: scale by its peak so it stays inside.
    let peak = 0.25;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    const k = (size * 0.46) / (peak * Math.SQRT2);
    const lim = size * 0.48;
    for (let i = 0; i < n; i++) {
      const a = l[i];
      const c = mono ? l[(i + 6) % n] : r[i];
      // Mid on the vertical axis, side on the horizontal one.
      const x = gx + Math.max(-lim, Math.min(lim, ((a - c) / Math.SQRT2) * k * (mono ? 2.2 : 1)));
      const y = gy - Math.max(-lim, Math.min(lim, ((a + c) / Math.SQRT2) * k));
      if (i === 0) b.moveTo(x, y);
      else b.lineTo(x, y);
    }
    return b.build();
  };
  const gonio = useDerivedValue(() => lissajous(waveL.value, waveR.value));
  const trail1 = useDerivedValue(() => {
    const f = frames.value[1];
    return f ? lissajous(f[0], f[1]) : Skia.Path.Make();
  });
  const trail2 = useDerivedValue(() => {
    const f = frames.value[2];
    return f ? lissajous(f[0], f[1]) : Skia.Path.Make();
  });

  const trace = useDerivedValue(() => {
    const l = waveL.value;
    const b = Skia.PathBuilder.Make();
    const n = Math.min(l.length, WAVE_POINTS);
    if (n < 2 || th <= 0) return b.build();
    const mid = ty + th / 2;
    let peak = 0.25;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(l[i]));
    for (let i = 0; i < n; i++) {
      const x = tx + (i / (n - 1)) * tw;
      const y = mid - Math.max(-1, Math.min(1, l[i] / peak)) * th * 0.42;
      if (i === 0) b.moveTo(x, y);
      else b.lineTo(x, y);
    }
    return b.build();
  });

  const graticule = (() => {
    const b = Skia.PathBuilder.Make();
    const r = size / 2;
    b.moveTo(gx - r, gy);
    b.lineTo(gx + r, gy);
    b.moveTo(gx, gy - r);
    b.lineTo(gx, gy + r);
    b.moveTo(gx - r * 0.7, gy - r * 0.7);
    b.lineTo(gx + r * 0.7, gy + r * 0.7);
    b.moveTo(gx + r * 0.7, gy - r * 0.7);
    b.lineTo(gx - r * 0.7, gy + r * 0.7);
    for (let k = 1; k < 8; k++) {
      const x = tx + (tw * k) / 8;
      b.moveTo(x, ty);
      b.lineTo(x, ty + th);
    }
    for (let k = 1; k < 4; k++) {
      const y = ty + (th * k) / 4;
      b.moveTo(tx, y);
      b.lineTo(tx + tw, y);
    }
    return b.build();
  })();

  if (size <= 0) return null;
  const gonioClip = Skia.RRectXY(Skia.XYWHRect(gx - size / 2, gy - size / 2, size, size), size / 2, size / 2);
  const traceClip = Skia.RRectXY(Skia.XYWHRect(tx, ty, Math.max(0, tw), Math.max(0, th)), 12, 12);

  return (
    <Canvas style={{ width, height }}>
      <RoundedRect x={gx - size / 2} y={gy - size / 2} width={size} height={size} r={size / 2} color="#06140D" />
      <RoundedRect x={tx} y={ty} width={tw} height={th} r={12} color="#06140D" />
      <Path path={graticule} style="stroke" strokeWidth={1} color="rgba(124,255,178,0.12)" />
      <Circle cx={gx} cy={gy} r={size / 2} style="stroke" strokeWidth={1.5} color="rgba(124,255,178,0.25)" />
      <Group clip={gonioClip}>
        <Group opacity={0.18}>
          <Path path={trail2} style="stroke" strokeWidth={1.4} color={PHOSPHOR} />
        </Group>
        <Group opacity={0.35}>
          <Path path={trail1} style="stroke" strokeWidth={1.4} color={PHOSPHOR} />
        </Group>
        <Path path={gonio} style="stroke" strokeWidth={1.6} strokeJoin="round" color={PHOSPHOR}>
          <BlurMask blur={2} style="solid" />
        </Path>
      </Group>
      {th > 0 ? (
        <Group clip={traceClip}>
          <Path path={trace} style="stroke" strokeWidth={1.8} strokeJoin="round" color={PHOSPHOR}>
            <BlurMask blur={2.5} style="solid" />
          </Path>
        </Group>
      ) : null}
    </Canvas>
  );
}
