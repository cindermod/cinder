/** Calls back when target gets the property, now or later. */
export function onceDefined<T extends object, K extends PropertyKey>(target: T, property: K, callback: (value: K extends keyof T ? T[K] : any) => void): void;
