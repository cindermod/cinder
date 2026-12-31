/** Not `false`, `0`, an empty text, `null` or `undefined`. Good in `filter()`. */
export function isTruthy<T>(item: T): item is Exclude<T, 0 | "" | false | null | undefined>;
/** Not `null` and not `undefined`. Good in `filter()`. */
export function isNonNullish<T>(item: T): item is NonNullable<T>;
