import type { HTMLAttributes, ReactNode } from "react";

/** In px. */
export const TextSizes: { readonly xxs: 10; readonly xs: 12; readonly sm: 14; readonly md: 16; readonly lg: 20; readonly xl: 24; readonly xxl: 32 };
export const TextWeights: Readonly<Record<"thin" | "extralight" | "light" | "normal" | "medium" | "semibold" | "bold" | "extrabold", number>>;
export type TextSize = keyof typeof TextSizes;
export type TextWeight = keyof typeof TextWeights;
export interface TextProps extends HTMLAttributes {
    size?: TextSize;
    weight?: TextWeight;
    tag?: string;
    /** false: the colour of what is around it. */
    defaultColor?: boolean;
}
export function Text(props: TextProps): ReactNode;
export const BaseText: typeof Text;
