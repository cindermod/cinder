// Phoenix has no web code to patch: `patches` in definePlugin do nothing. These work on the texts themselves.
type Replace = string | ((match: string, ...groups: string[]) => string);
export function wrapFactorySource(source: string): string;
export function canonicalizeMatch<T extends string | RegExp>(match: T): T extends string ? string : RegExp;
export function canonicalizeReplace<T extends Replace>(replace: T, pluginPath: string): T extends string ? string : (...args: any[]) => string;
export function canonicalizeReplacement(replacement: { match: string | RegExp; replace: Replace }, pluginPath: string): void;
export function canonicalizeFind(patch: { find: string | RegExp }): void;
