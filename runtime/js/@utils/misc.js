/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/misc.ts (the parts that make sense without a DOM)
// The timer is the caller's (as a setTimeout of its own would be): a plugin that stops while it
// sleeps is not woken up again.
export const sleep = ms => new Promise(r => globalThis.__cinder.timers.set(r, ms, { owner: globalThis.__cinder.currentOwner() }));
export function isObject(o) { return typeof o === "object" && o !== null && !Array.isArray(o); }
export function isNonNullish(v) { return v != null; }
export function pluralise(amount, singular, plural = singular + "s") { return amount === 1 ? `${amount} ${singular}` : `${amount} ${plural}`; }
export function classes(...c) { return c.filter(Boolean).join(" "); }
// A Discord link stays in the client where the host can do that (js/cinder.js openUrl).
export function openUrl(url) { globalThis.__cinder.openUrl(url); }
// Cinder: asks Phoenix to redraw its windows, so hooks like channelListName are asked again.
export function requestRedraw() { globalThis.__native.requestRedraw?.(); }
// The same when only channelListName answers changed. Does nothing where no channel row asks for them
// (Linux and macOS for now, __native.channelListRows), as a redraw is expensive.
export function redrawChannelNames() {
    const N = globalThis.__native;
    if (N.channelListRows?.() !== 0) N.requestRedraw?.();
}
export const isPluginDev = () => false, shouldShowContributorBadge = () => false;   // (Cinder has no list of Vencord's authors)
export const identity = value => value;
export function isObjectEmpty(obj) { return !Object.keys(obj).length; }
export function parseUrl(url) { try { return new URL(url); } catch { return null; } }
export function interpolateIfDefined(strings, ...args) { return args.some(a => a == null) ? "" : String.raw({ raw: strings }, ...args); }
export function tryOrElse(func, fallback) {
    try {
        const res = func();
        return res instanceof Promise ? res.catch(() => fallback) : res;
    } catch { return fallback; }
}
export function removeFromArray(arr, predicate) {
    const i = arr.findIndex(predicate);
    if (i !== -1) arr.splice(i, 1);
}
