export interface CollatorOptions { sensitivity?: "base" | "accent" | "case" | "variant"; numeric?: boolean; }
/** Which of two texts comes first in a list for people: accents and capitals only decide between equal words. */
export function compare(a: string, b: string, options?: CollatorOptions): number;
/** Intl.Collator, which the engine doesn't have. */
export class Collator {
    constructor(locales?: string | readonly string[], options?: CollatorOptions);
    compare: (a: string, b: string) => number;
    resolvedOptions(): Record<string, any>;
    static supportedLocalesOf(locales?: string | readonly string[]): string[];
}
