// Vencord's webpack finders. Phoenix is not a web app and has no webpack: a store is found by its name,
// and anything Cinder has by its props. The rest is a stand-in that says so in the log and does nothing.
// New code imports from @webpack/common instead.

type FilterFn = (module: any) => boolean;
export const filters: {
    byProps(...props: string[]): FilterFn;
    byCode(...code: (string | RegExp)[]): FilterFn;
    byStoreName(name: string): FilterFn;
    componentByCode(...code: (string | RegExp)[]): FilterFn;
};
/** A store by its name: `findStoreLazy("UserStore")`. */
export function findStore(name: string): any;
export function findStoreLazy(name: string): any;
export function findByProps(...props: string[]): any;
export function findByPropsLazy(...props: string[]): any;
/** @deprecated Not on Phoenix: finds nothing. */
export function find(filter: FilterFn, options?: any): undefined;
/** @deprecated Not on Phoenix: finds nothing. */
export function findAll(filter: FilterFn): any[];
/** @deprecated Not on Phoenix: finds nothing. */
export function findBulk(...filters: FilterFn[]): undefined[];
/** @deprecated Not on Phoenix: a stand-in that does nothing. */
export function findLazy(filter: FilterFn): any;
/** @deprecated Not on Phoenix: a stand-in that does nothing. */
export function findByCode(...code: (string | RegExp)[]): any;
/** @deprecated Not on Phoenix: a stand-in that does nothing. */
export function findByCodeLazy(...code: (string | RegExp)[]): any;
/** @deprecated Not on Phoenix: draws nothing. */
export function findComponentByCode<P = any>(...code: (string | RegExp)[]): (props: P) => null;
/** @deprecated Not on Phoenix: draws nothing. */
export function findComponentByCodeLazy<P = any>(...code: (string | RegExp)[]): (props: P) => null;
/** @deprecated Not on Phoenix: draws nothing. */
export function findComponentLazy<P = any>(filter: FilterFn): (props: P) => null;
/** @deprecated Not on Phoenix: draws nothing. */
export function findExportedComponentLazy<P = any>(...props: string[]): (props: P) => null;
/** @deprecated Not on Phoenix: loads nothing. */
export function extractAndLoadChunks(code: any, matcher?: RegExp): Promise<void>;
/** @deprecated Not on Phoenix: loads nothing. */
export function extractAndLoadChunksLazy(code: any, matcher?: RegExp): () => Promise<void>;
/** @deprecated Not on Phoenix: never calls back. */
export function waitFor(filter: any, callback: (module: any) => void): void;
/** @deprecated Not on Phoenix: finds nothing. */
export function search(...code: (string | RegExp)[]): Record<string, never>;
/** @deprecated There are no class names here: gives the names back. */
export function findCssClasses(...classes: string[]): Record<string, string>;
/** @deprecated There are no class names here: gives the names back. */
export function findCssClassesLazy(...classes: string[]): Record<string, string>;
/** A key that Cinder has itself, `useStatusFillColor` for example, is that; any other is a stand-in. */
export function mapMangledModule<K extends string>(code: string | RegExp | (string | RegExp)[], mappers: Record<K, FilterFn>): Record<K, any>;
export function mapMangledModuleLazy<K extends string>(code: string | RegExp | (string | RegExp)[], mappers: Record<K, FilterFn>): Record<K, any>;
export function proxyLazyWebpack<T = any>(factory: () => T): T;
export const onceReady: Promise<void>;
/** @deprecated Not on Phoenix: always undefined. */
export const wreq: any;
/** @deprecated Not on Phoenix: always empty. */
export const cache: Record<string, any>;
/** @deprecated Not on Phoenix: matches nothing. */
export const DefaultExtractAndLoadChunksRegex: RegExp;
/** @deprecated Not on Phoenix: always null. */
export function findModuleId(...code: (string | RegExp)[]): null;
/** @deprecated Not on Phoenix: always null. */
export function findModuleFactory(...code: (string | RegExp)[]): null;
/** @deprecated Not on Phoenix: always null. */
export function extract(id: any): null;
