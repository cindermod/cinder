// Values that outlive a restart, kept as JSON in Cinder's folder (datastore.json): no Blob, no Map.

/** A bucket of its own: give it as the last argument. Without one the keys are shared by all plugins. */
export interface UseStore { readonly name: string; }
export function createStore(dbName: string, storeName: string): UseStore;
export function get<T = any>(key: IDBValidKey, store?: UseStore): Promise<T | undefined>;
export function getMany<T = any>(keys: readonly IDBValidKey[], store?: UseStore): Promise<(T | undefined)[]>;
export function set(key: IDBValidKey, value: any, store?: UseStore): Promise<void>;
export function setMany(entries: readonly (readonly [IDBValidKey, any])[], store?: UseStore): Promise<void>;
export function update<T = any>(key: IDBValidKey, updater: (old: T | undefined) => T, store?: UseStore): Promise<void>;
export function del(key: IDBValidKey, store?: UseStore): Promise<void>;
export function delMany(keys: readonly IDBValidKey[], store?: UseStore): Promise<void>;
export function clear(store?: UseStore): Promise<void>;
export function keys(store?: UseStore): Promise<string[]>;
export function values<T = any>(store?: UseStore): Promise<T[]>;
export function entries<T = any>(store?: UseStore): Promise<[string, T][]>;
type IDBValidKey = string | number;
