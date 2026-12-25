import type { HTMLProps, ReactElement } from "react";

/** The sizes of text, in pixels. */
export const TextSizes: { xxs: 10; xs: 12; sm: 14; md: 16; lg: 20; xl: 24; xxl: 32; };
/** How bold text can be. */
export const TextWeights: { thin: 100; extralight: 200; light: 300; normal: 400; medium: 500; semibold: 600; bold: 700; extrabold: 800; };
export interface TextProps extends HTMLProps {
    tag?: keyof JSX.IntrinsicElements;
    size?: keyof typeof TextSizes;
    weight?: keyof typeof TextWeights;
    /** `false`: the colour of what is around it. */
    defaultColor?: boolean;
}
/** Text in one of Discord's sizes. */
export function Text(props: TextProps): ReactElement;
/** The same as `Text`. */
export const BaseText: typeof Text;
