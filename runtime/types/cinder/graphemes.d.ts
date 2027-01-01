/** Character groups for reversing text. QuickJS covers common emoji and combining marks. */
export function graphemes(text: string): string[];

/** Whole clusters within max UTF-16 units. If the first one cannot fit, keep complete code points of it. */
export function graphemePrefix(text: string, max: number): string;

/** Plain text at even positions. Odd positions hold complete links, code, mentions, emoji or timestamps. */
export function splitMessageTokens(text: string): string[];
