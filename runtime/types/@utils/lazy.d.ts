/**
 * Gives a function that makes something the first time it is called, and the same thing after that.
 * @param attempts How often it tries when nothing comes back. 5 if you leave it out.
 */
export function makeLazy<T>(factory: () => T, attempts?: number): () => T;
/**
 * Stands in for an object that is only made when you first use it.
 * @example
 * const table = proxyLazy(() => buildBigTable());
 */
export function proxyLazy<T>(factory: () => T, attempts?: number, isChild?: boolean): T;
/** The key of the function that makes the thing behind a `proxyLazy`. */
export const SYM_LAZY_GET: unique symbol;
/** The key of the thing behind a `proxyLazy`, `undefined` until it is made. */
export const SYM_LAZY_CACHED: unique symbol;
