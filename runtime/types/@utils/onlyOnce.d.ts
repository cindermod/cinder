/** Gives a function that runs yours the first time, and after that only gives the same result again. */
export function onlyOnce<F extends (...args: any[]) => any>(f: F): F;
