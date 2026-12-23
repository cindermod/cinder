// Phoenix has no CSS, so class names style nothing. Style with inline styles.
type ClassNames = string | false | null | undefined | readonly string[] | Record<string, unknown>;
/** `const cl = classNameFactory("vc-mine-"); cl("a", { b: true })` is "vc-mine-a vc-mine-b". */
export function classNameFactory(prefix?: string): (...names: ClassNames[]) => string;
export function classNameToSelector(name: string, prefix?: string): string;
/** @deprecated Not on Phoenix: what it gives styles nothing. */
export function createAndAppendStyle(id: string, ...rest: any[]): { id: string; textContent: string; remove(): void };
