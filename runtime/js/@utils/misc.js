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
export function requestRedraw(...places) { globalThis.__native.requestRedraw?.(...places); }
