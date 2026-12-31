/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder extension (Vencord changes Discord's web assets with webpack patches and CSS instead):
// another file in place of one of Phoenix's embedded assets, by path ("mana/status-idle.svg",
// "lottie/WavingHand.json"). Windows only (core/asset_overrides.cpp hooks Phoenix's asset lookup).
//
//   addAssetOverride(path, replacement)  `path` loads as `replacement` from now on:
//                                          "other/path.svg" or { path }: another embedded asset,
//                                            in the same bundle (asset folder) as `path`;
//                                          { data }: the file's contents (a string, e.g. an SVG).
//                                        True when this build applies it.
//   removeAssetOverride(path)            takes it away again (in your plugin's stop()).
//   assetOverridesSupported()            whether this build applies them at all.
//   assetOverridesPlatformSupported()    whether this platform can (Windows only for now).
//
// Phoenix keeps an SVG it has drawn (per path and size), so an override reaches icons drawn after
// it is in: ones already on screen change after a restart. A native plugin that changes icons
// from the first frame registers in C++ instead (core/asset_overrides.h AssetOverride).
// Up to 256 overrides, paths up to 512 bytes, data up to 8 MiB of text (a string's UTF-8: SVG,
// JSON animations; not binary files). An override is its plugin's: another plugin's
// removeAssetOverride does not take it away; where two plugins override one path, the later
// add wins.
const N = globalThis.__native;
const C = globalThis.__cinder;
const MAX_ENTRIES = 256, MAX_PATH = 512, MAX_DATA = 8 << 20;

const overrides = new Map();   // per source and path, in the order added

function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { n += 4; i++; }
        else n += 3;
    }
    return n;
}

const keyOf = (source, path) => JSON.stringify([source, path]);

function drop(source, path) {
    let changed = false;
    for (const [key, entry] of overrides) {
        if (path !== undefined && entry.path !== path) continue;
        if (C.registeredBy(entry.source, source)) { overrides.delete(key); changed = true; }
    }
    return changed && push();
}
C.removed.add(name => drop(name));

function push() {
    const all = {};
    for (const { path, r } of overrides.values()) {
        delete all[path];   // the later add goes last, so it wins
        all[path] = r;
    }
    return !!N.assetOverrides?.(JSON.stringify(all));
}

export function addAssetOverride(path, replacement) {
    if (typeof path !== "string" || !path) throw new TypeError("addAssetOverride: path must be a non-empty string");
    if (utf8Length(path) > MAX_PATH) throw new RangeError(`addAssetOverride: path over ${MAX_PATH} bytes`);
    let r;
    if (typeof replacement === "string" && replacement) r = { path: replacement };
    else if (typeof replacement?.path === "string" && replacement.path) r = { path: replacement.path };
    else if (typeof replacement?.data === "string" && replacement.data) r = { data: replacement.data };
    else throw new TypeError("addAssetOverride: replacement must be a path, { path } or { data } (text)");
    if (r.path === path) throw new TypeError("addAssetOverride: a path cannot replace itself");
    if (r.path && utf8Length(r.path) > MAX_PATH) throw new RangeError(`addAssetOverride: replacement path over ${MAX_PATH} bytes`);
    if (r.data && utf8Length(r.data) > MAX_DATA) throw new RangeError("addAssetOverride: data over 8 MiB");
    const source = C.registrationSource(), key = keyOf(source, path);
    if (!overrides.has(key) && overrides.size >= MAX_ENTRIES) throw new RangeError(`addAssetOverride: more than ${MAX_ENTRIES} overrides`);
    overrides.delete(key);   // re-added: goes last
    overrides.set(key, { source, path, r });
    return push();
}

// Takes away this plugin's override of `path`. True when the native side took the change.
export function removeAssetOverride(path) {
    return typeof path === "string" && drop(C.registrationSource(), path);
}
export function assetOverridesSupported() {
    return !!N.assetOverrides?.();
}

export function assetOverridesPlatformSupported() {
    return !!N.assetOverridesPlatform?.();
}
