/**
 * A member's avatar in a room: their picture in a circle, ringed in their colour.
 * (Named Gem from when rooms used minerals; the colour is still the identity.)
 */
import { memo } from 'react';
import { Image } from 'expo-image';
import { gemFor } from '@/jam/store';

export const Gem = memo(function Gem({ color, size }: { color: string; size: number }) {
  const ring = size >= 26 ? 2 : size >= 16 ? 1.5 : 1;
  return (
    <Image
      source={gemFor(color).avatar}
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth: ring, borderColor: color }}
      contentFit="cover"
      cachePolicy="memory"
      recyclingKey={color}
    />
  );
});
