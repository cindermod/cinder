export type ClassNameFactoryArg = string | string[] | Record<string, unknown> | false | null | undefined | 0 | "";
/**
 * Makes a function that puts class names together, with the same start for all of them.
 * @example
 * const cl = classNameFactory("my-plugin-");
 * cl("row", { open: true, last: false }); // "my-plugin-row my-plugin-open"
 */
export function classNameFactory(prefix?: string): (...args: ClassNameFactoryArg[]) => string;
/** `"a b"` is `".a.b"`. */
export function classNameToSelector(name: string, prefix?: string): string;
/** Discord has no web page here, so this gives an object that you can write into and that changes nothing. */
export function createAndAppendStyle(id: string, target?: unknown): { id: string; textContent: string; disabled: boolean; dataset: Record<string, string>; remove(): void; };
