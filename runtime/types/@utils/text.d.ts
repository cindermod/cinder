export function wordsFromCamel(text: string): string[];
export function wordsFromSnake(text: string): string[];
export function wordsFromKebab(text: string): string[];
export function wordsFromPascal(text: string): string[];
export function wordsFromTitle(text: string): string[];
/** `["my", "words"]` is `"myWords"`. */
export function wordsToCamel(words: string[]): string;
/** `["my", "words"]` is `"MY_WORDS"`. */
export function wordsToSnake(words: string[]): string;
/** `["my", "words"]` is `"my-words"`. */
export function wordsToKebab(words: string[]): string;
/** `["my", "words"]` is `"MyWords"`. */
export function wordsToPascal(words: string[]): string;
/** `["my", "words"]` is `"My Words"`. */
export function wordsToTitle(words: string[]): string;
/**
 * A time in words.
 * @param short `true` for one letter: "1 h and 5 m".
 * @example formatDurationVerbose(3661, "seconds") // "1 hour, 1 minute and 1 second"
 */
export function formatDurationVerbose(time: number, unit: "years" | "months" | "weeks" | "days" | "hours" | "minutes" | "seconds", short?: boolean): string;
/** `90000` is `"01:30"`, or `"1m 30s"` with `human`. */
export function formatDuration(ms: number, human?: boolean): string;
/** From Equicord: the same, but the days are in the row too, and `seconds: false` leaves the seconds out. */
export function formatDurationMs(ms: number, human?: boolean, seconds?: boolean): string;
/** `["a", "b", "c"]` is `"a, b and c"`. */
export function humanFriendlyJoin(elements: string[]): string;
export function humanFriendlyJoin<T>(elements: T[], mapper: (element: T) => string): string;
/** Puts the text into a code block. */
export function makeCodeblock(text: string, language?: string): string;
/** A template that takes away the space all lines begin with. */
export function stripIndent(strings: TemplateStringsArray, ...values: any[]): string;
/** A character without a width. */
export const ZWSP: "\u200b";
/** Puts the text between two backticks, whatever is in it. */
export function toInlineCode(text: string): string;
/** The text as part of a regular expression that finds exactly it. */
export const escapeRegExp: (text: string) => string;
