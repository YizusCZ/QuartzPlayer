/**
 * A cover as a soft, out-of-focus wash that fills its parent. A tiny thumbnail
 * is decoded and lightly blurred, and the GPU's scaling does the rest: the
 * same look as a large blur on the full cover, for a fraction of its memory
 * and CPU (the trick MiseBackdrop uses).
 */
import { memo, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Image } from 'expo-image';

const THUMB = 32;

export const SoftBlur = memo(function SoftBlur({
  uri,
  opacity = 1,
  transition = 300,
}: {
  uri: string;
  opacity?: number;
  transition?: number;
}) {
  const [side, setSide] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    const s = Math.max(width, height);
    setSide((prev) => (prev === s ? prev : s));
  };
  // Scaled a little past the edges so the blur's soft border stays off screen.
  const scale = (side * 1.25) / THUMB;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]} onLayout={onLayout}>
      {side > 0 ? (
        <Image
          source={{ uri }}
          style={[styles.thumb, { opacity, transform: [{ scale }] }]}
          contentFit="cover"
          blurRadius={2}
          transition={transition}
          cachePolicy="memory-disk"
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  thumb: { width: THUMB, height: THUMB },
});
