/** Calls factory when the value is first asked for, and again while it gives undefined, `attempts` times at most. */
export function makeLazy<T>(factory: () => T, attempts?: number): () => T;
/** The value itself, made when something of it is first used. */
export function proxyLazy<T>(factory: () => T, attempts?: number, isChild?: boolean): T;
/** @internal */
export const SYM_LAZY_GET: unique symbol;
/** @internal */
export const SYM_LAZY_CACHED: unique symbol;
