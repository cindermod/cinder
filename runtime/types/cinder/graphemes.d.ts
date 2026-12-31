/** Character groups for reversing text. QuickJS covers common emoji and combining marks. */
export function graphemes(text: string): string[];

/** Plain text at even positions. Odd positions hold complete links, code, mentions, emoji or timestamps. */
export function splitMessageTokens(text: string): string[];
