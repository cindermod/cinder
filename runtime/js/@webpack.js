/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's webpack finders. Phoenix is not a web app, so there are no webpack modules: stores
// resolve to Cinder's stores by name, everything else is a stand-in that logs what was asked for
// and does nothing (calls return undefined, properties are further stand-ins).
import * as Stores from "cinder/stores";
import * as Common from "@webpack/common";
import { inventory } from "cinder/missing";

const missing = new Set();
function stub(what) {
    if (!missing.has(what)) { missing.add(what); console.warn(`[webpack] not available on Phoenix: ${what}`); }
    const f = function () { };
    return new Proxy(f, {
        get: (_, k) => k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : stub(`${what}.${String(k)}`),
        apply: () => undefined,
        construct: () => ({}),
    });
}

const lookup = name => Stores[name] ?? Common[name];

export const filters = {
    byProps: (...props) => m => props.every(p => m?.[p] !== undefined),
    byCode: (...code) => m => typeof m === "function" && code.every(c => String(m).includes(c)),
    byStoreName: name => m => m?.getName?.() === name,
    componentByCode: (...code) => m => false,
};
export const find = (filter, opts) => undefined;
export const findAll = () => [];
export const findBulk = (...f) => f.map(() => undefined);
export const findByProps = (...props) => Object.values({ ...Stores, ...Common }).find(m => m && typeof m === "object" && !inventory.has(m) && props.every(p => m[p] !== undefined)) ?? stub(`findByProps(${props.join(",")})`);
export const findByPropsLazy = findByProps;
export const findByCode = (...code) => stub(`findByCode(${code.join(",")})`);
export const findByCodeLazy = findByCode;
export const findStore = name => lookup(name) ?? stub(`findStore(${name})`);
export const findStoreLazy = findStore;
export const findComponentByCode = (...code) => () => null;
export const findComponentByCodeLazy = findComponentByCode;
export const findComponentLazy = () => () => null;
export const findExportedComponentLazy = () => () => null;
export const findLazy = () => stub("findLazy");
export const findCssClasses = (...classes) => Object.fromEntries(classes.map(c => [c, c]));
export const findCssClassesLazy = findCssClasses;
// Keys Cinder provides itself (in @webpack/common, e.g. useStatusFillColor) resolve to those.
export const mapMangledModule = (code, mappers) => Object.fromEntries(Object.keys(mappers).map(k => [k, lookup(k) ?? stub(`mapMangledModule.${k}`)]));
export const mapMangledModuleLazy = mapMangledModule;
export const proxyLazyWebpack = factory => { try { return factory(); } catch { return stub("proxyLazyWebpack"); } };
export const extractAndLoadChunksLazy = () => () => Promise.resolve();
export const extractAndLoadChunks = () => Promise.resolve();
export const waitFor = () => { };
export const onceReady = Promise.resolve();
export const search = () => ({});
export const wreq = undefined, cache = {};
export const DefaultExtractAndLoadChunksRegex = /(?!)/;   // (there are no chunks: it matches nothing)
export const findModuleId = () => null, findModuleFactory = () => null, extract = () => null;
