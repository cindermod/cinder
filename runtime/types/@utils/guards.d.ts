type Truthy<T> = T extends false | "" | 0 | null | undefined ? never : T;
export function isTruthy<T>(item: T): item is Truthy<T>;
export function isNonNullish<T>(item: T): item is NonNullable<T>;
