/** wordsToTitle(wordsFromKebab("a-b")) is "A B". */
export function wordsFromCamel(text: string): string[];
export function wordsFromSnake(text: string): string[];
export function wordsFromKebab(text: string): string[];
export function wordsFromPascal(text: string): string[];
export function wordsFromTitle(text: string): string[];
export function wordsToCamel(words: readonly string[]): string;
export function wordsToSnake(words: readonly string[]): string;
export function wordsToKebab(words: readonly string[]): string;
export function wordsToPascal(words: readonly string[]): string;
export function wordsToTitle(words: readonly string[]): string;

export type DurationUnit = "years" | "months" | "weeks" | "days" | "hours" | "minutes" | "seconds";
/** (3723, "seconds"): "1 hour, 2 minutes and 3 seconds"; short: "1 h, 2 m and 3 s". */
export function formatDurationVerbose(time: number, unit: DurationUnit, short?: boolean): string;
/** (3723000): "01:02:03"; human: "1h 2m 3s". */
export function formatDuration(ms: number, human?: boolean): string;
/** ["a", "b", "c"]: "a, b and c". */
export function humanFriendlyJoin(elements: readonly string[]): string;
export function humanFriendlyJoin<T>(elements: readonly T[], mapper: (element: T) => string): string;
export function makeCodeblock(text: string, language?: string): string;
/** A template's tag: takes away the indent that all lines have. */
export function stripIndent(strings: TemplateStringsArray, ...values: any[]): string;
/** A space with no width. */
export const ZWSP: string;
export function toInlineCode(text: string): string;
export function escapeRegExp(text: string): string;
