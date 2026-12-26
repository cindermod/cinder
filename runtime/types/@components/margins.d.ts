/** Class names that give an element space on one side, for example `className={Margins.top8}`. */
export const Margins: { readonly [name in `${"top" | "bottom" | "left" | "right"}${8 | 16 | 20}`]: string; };
/** Vencord's own use. Gives an empty text. */
export function generateMarginCss(): string;
