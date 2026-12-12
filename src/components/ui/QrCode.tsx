import { useMemo } from 'react';
import Svg, { Path, Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';

/** Código QR vectorial (un solo Path: barato de dibujar y nítido a cualquier tamaño). */
export function QrCode({
  value,
  size,
  color = '#000000',
  background = '#FFFFFF',
  margin = 2,
}: {
  value: string;
  size: number;
  color?: string;
  background?: string;
  margin?: number;
}) {
  const { d, count } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value, 'Byte');
    qr.make();
    const n = qr.getModuleCount();
    let path = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) path += `M${c + margin} ${r + margin}h1v1h-1z`;
      }
    }
    return { d: path, count: n + margin * 2 };
  }, [value, margin]);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${count} ${count}`}>
      <Rect x={0} y={0} width={count} height={count} fill={background} />
      <Path d={d} fill={color} />
    </Svg>
  );
}
