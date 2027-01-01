/** `true` only if both types are the same, so that `any` isn't taken for everything. */
export type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
export declare function is<T extends boolean>(yes: T): void;
