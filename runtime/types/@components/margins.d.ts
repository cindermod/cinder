/** Class names that Cinder reads as margins: `className={Margins.top8}`. Phoenix has no other CSS. */
export const Margins: Readonly<Record<`${"top" | "bottom" | "left" | "right"}${8 | 16 | 20}`, string>>;
/** @internal */
export function generateMarginCss(): string;
