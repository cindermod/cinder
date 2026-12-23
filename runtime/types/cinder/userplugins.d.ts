// Cinder's own question about plugins from the plugins folder. Nothing here is for plugins.
interface Question { name: string; file: string; key: string; sha256: string; changed: boolean; [field: string]: any; }
/** @internal */
export function texts(question: Question): { title: string; intro: string };
/** @internal */
export const POWERS: readonly string[];
/** @internal */
export const TRUST: string;
/** @internal */
export const DEV: string;
/** @internal */
export const PROBLEMS: Record<"write" | "read" | "dev" | "big", (question?: any) => string>;
