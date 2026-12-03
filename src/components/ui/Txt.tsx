import { Text, type TextProps } from 'react-native';
import { colors, fonts, miseOn } from '@/theme';

type Variant = 'display' | 'title' | 'heading' | 'body' | 'bodyStrong' | 'caption' | 'label' | 'mono';

const variants: Record<
  Variant,
  { fontFamily: string; fontSize: number; color: string; letterSpacing?: number; lineHeight?: number }
> = {
  // Mise sets titles like the player's: tall condensed type, a film title card.
  display: miseOn
    ? { fontFamily: fonts.condensedBold, fontSize: 36, lineHeight: 40, color: colors.text, letterSpacing: -0.2 }
    : { fontFamily: fonts.bold, fontSize: 30, color: colors.text, letterSpacing: -0.4 },
  title: miseOn
    ? { fontFamily: fonts.condensedBold, fontSize: 25, color: colors.text, letterSpacing: 0 }
    : { fontFamily: fonts.semibold, fontSize: 22, color: colors.text, letterSpacing: -0.2 },
  heading: { fontFamily: fonts.semibold, fontSize: 17, color: colors.text },
  body: { fontFamily: fonts.regular, fontSize: 15, color: colors.text, lineHeight: 20 },
  bodyStrong: { fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  caption: { fontFamily: fonts.regular, fontSize: 13, color: colors.textDim },
  label: miseOn
    ? { fontFamily: fonts.condensed, fontSize: 12.5, color: colors.textMute, letterSpacing: 2.2 }
    : { fontFamily: fonts.condensed, fontSize: 12, color: colors.textDim, letterSpacing: 1.4 },
  mono: { fontFamily: fonts.medium, fontSize: 12, color: colors.textDim, letterSpacing: 0.3 },
};

export function Txt({ variant = 'body', style, ...rest }: TextProps & { variant?: Variant }) {
  return <Text {...rest} style={[variants[variant], { fontVariant: ['tabular-nums'] }, style]} />;
}
