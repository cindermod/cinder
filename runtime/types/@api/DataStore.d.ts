/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** A place of your own for values, made with `createStore`. */
export interface UseStore { readonly name: string }
type Key = string | number;

/**
 * Makes a place of your own, so that your keys never meet those of another plugin.
 * @example
 * const store = createStore("MyPlugin", "notes");
 * await set("first", { text: "Hello" }, store);
 */
export function createStore(database: string, name: string): UseStore;
/** Reads a value. `undefined` if there is none. */
export function get<T = any>(key: Key, store?: UseStore): Promise<T | undefined>;
/** Reads several values at once, in the same order. */
export function getMany<T = any>(keys: Key[], store?: UseStore): Promise<(T | undefined)[]>;
/** Saves a value on this computer. It has to be something that fits into JSON. */
export function set(key: Key, value: any, store?: UseStore): Promise<void>;
/** Saves several values at once. */
export function setMany(entries: [Key, any][], store?: UseStore): Promise<void>;
/**
 * Changes a value, also when two places do it at the same time.
 * @example await update("count", (count = 0) => count + 1);
 */
export function update<T = any>(key: Key, change: (old: T | undefined) => T, store?: UseStore): Promise<void>;
/** Deletes a value. */
export function del(key: Key, store?: UseStore): Promise<void>;
/** Deletes several values. */
export function delMany(keys: Key[], store?: UseStore): Promise<void>;
/** Deletes everything in the store. */
export function clear(store?: UseStore): Promise<void>;
/** All keys. */
export function keys<K extends Key = string>(store?: UseStore): Promise<K[]>;
/** All values. */
export function values<T = any>(store?: UseStore): Promise<T[]>;
/** All keys with their values. */
export function entries<K extends Key = string, T = any>(store?: UseStore): Promise<[K, T][]>;
