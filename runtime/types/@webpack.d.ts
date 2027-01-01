// Vencord looks things up in Discord's code. Discord's new app has no such code. Cinder finds its own stores and
// the names of @webpack/common; anything else is a stand-in that does nothing and writes one line into the log.

type Filter = (module: any) => boolean;
export const filters: {
    byProps(...props: string[]): Filter;
    byCode(...code: (string | RegExp)[]): Filter;
    byStoreName(name: string): Filter;
    componentByCode(...code: (string | RegExp)[]): Filter;
};
/** One of Cinder's stores by its name: `findStoreLazy("UserStore")`. Importing it from @webpack/common is better. */
export function findStore(name: string): any;
/** The same as `findStore`. */
export const findStoreLazy: typeof findStore;
/** Something of @webpack/common that has these names, `createFriendInvite` with its neighbours or `selectPrivateChannel`. Else a stand-in that does nothing. */
export function findByProps(...props: string[]): any;
/** The same as `findByProps`. */
export const findByPropsLazy: typeof findByProps;
/** Names of @webpack/common; the code isn't looked at. */
export function mapMangledModule<Name extends string>(code: string | RegExp | (string | RegExp)[], mappers: Record<Name, Filter>): Record<Name, any>;
/** The same as `mapMangledModule`. */
export const mapMangledModuleLazy: typeof mapMangledModule;
/** Runs the function at once. A stand-in if it fails. */
export function proxyLazyWebpack<T = any>(factory: () => T): T;
/** @deprecated Not on Cinder: always `undefined`. */
export function find(filter: Filter, options?: unknown): undefined;
/** @deprecated Not on Cinder: always empty. */
export function findAll(filter: Filter): any[];
/** @deprecated Not on Cinder: finds nothing. */
export function findBulk(...filters: Filter[]): undefined[];
/** @deprecated Not on Cinder: a stand-in that does nothing. */
export function findByCode(...code: (string | RegExp)[]): any;
/** @deprecated Not on Cinder: a stand-in that does nothing. */
export const findByCodeLazy: typeof findByCode;
/** @deprecated Not on Cinder: a component that shows nothing. */
export function findComponentByCode(...code: (string | RegExp)[]): (props: any) => null;
/** @deprecated Not on Cinder: a component that shows nothing. */
export const findComponentByCodeLazy: typeof findComponentByCode;
/** @deprecated Not on Cinder: a component that shows nothing. */
export function findComponentLazy(filter: Filter): (props: any) => null;
/** @deprecated Not on Cinder: a component that shows nothing. */
export function findExportedComponentLazy(...props: string[]): (props: any) => null;
/** @deprecated Not on Cinder: a stand-in that does nothing. */
export function findLazy(filter: Filter): any;
/** @deprecated Not on Cinder: gives the names back as they are. */
export function findCssClasses<Name extends string>(...classes: Name[]): Record<Name, string>;
/** @deprecated Not on Cinder: gives the names back as they are. */
export const findCssClassesLazy: typeof findCssClasses;
/** @deprecated Not on Cinder: does nothing. */
export function extractAndLoadChunksLazy(...args: unknown[]): () => Promise<void>;
/** @deprecated Not on Cinder: does nothing. */
export function extractAndLoadChunks(...args: unknown[]): Promise<void>;
/** @deprecated Not on Cinder: matches nothing. */
export const DefaultExtractAndLoadChunksRegex: RegExp;
/** @deprecated Not on Cinder: never calls you back. */
export function waitFor(...args: unknown[]): void;
/** Done from the start. */
export const onceReady: Promise<void>;
/** @deprecated Not on Cinder: always empty. */
export function search(...args: unknown[]): {};
/** @deprecated Not on Cinder. */
export const wreq: undefined;
/** @deprecated Not on Cinder: always empty. */
export const cache: {};
