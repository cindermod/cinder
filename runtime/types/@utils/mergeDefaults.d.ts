/** Fills in what obj doesn't have, in the objects inside it too, and gives it back. */
export function mergeDefaults<T extends object>(obj: T, defaults: object): T;
