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
// Up to 256 overrides, paths up to 512 bytes, data up to 8 MiB.
const N = globalThis.__native;

const overrides = new Map();   // path -> { path } | { data }

function push() {
    const all = {};
    for (const [path, r] of overrides) all[path] = r;
    return !!N.assetOverrides?.(JSON.stringify(all));
}

export function addAssetOverride(path, replacement) {
    if (typeof path !== "string" || !path) throw new TypeError("addAssetOverride: path must be a non-empty string");
    let r;
    if (typeof replacement === "string" && replacement) r = { path: replacement };
    else if (typeof replacement?.path === "string" && replacement.path) r = { path: replacement.path };
    else if (typeof replacement?.data === "string" && replacement.data) r = { data: replacement.data };
    else throw new TypeError("addAssetOverride: replacement must be a path, { path } or { data }");
    if (r.path === path) throw new TypeError("addAssetOverride: a path cannot replace itself");
    overrides.set(path, r);
    return push();
}

export function removeAssetOverride(path) {
    if (!overrides.delete(path)) return;
    push();
}

export function assetOverridesSupported() {
    return !!N.assetOverrides?.();
}

export function assetOverridesPlatformSupported() {
    return !!N.assetOverridesPlatform?.();
}
