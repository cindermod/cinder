/**
 * Gives a function that waits until it hasn't been called for `delay` milliseconds, and only then calls yours, once.
 * @param delay 300 if you leave it out.
 * @example
 * const save = debounce((text: string) => DataStore.set("my-plugin-notes", text), 1000);
 */
export function debounce<T extends (...args: any[]) => any>(func: T, delay?: number): (...args: Parameters<T>) => void;
