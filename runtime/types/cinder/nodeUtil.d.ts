// import ... from "util" in a plugin's native.ts: what of Node's Cinder has.

/** A function that ends with a callback `(error, value)`, as one that gives a promise. */
export function promisify(fn: (...args: any[]) => void): (...args: any[]) => Promise<any>;
declare const util: { promisify: typeof promisify };
export default util;
