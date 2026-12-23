/** Calls f the first time only, and gives what it returned then. */
export function onlyOnce<F extends (...args: any[]) => any>(f: F): F;
