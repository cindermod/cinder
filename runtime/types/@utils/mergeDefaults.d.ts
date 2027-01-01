/** Puts everything into `obj` that is in `defaults` and missing there, also inside of the objects in it. Gives `obj` back. */
export function mergeDefaults<T extends object>(obj: Partial<T>, defaults: T): T;
