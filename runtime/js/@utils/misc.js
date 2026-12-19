/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/misc.ts (the parts that make sense without a DOM)
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export function isObject(o) { return typeof o === "object" && o !== null && !Array.isArray(o); }
export function isNonNullish(v) { return v != null; }
export function pluralise(amount, singular, plural = singular + "s") { return amount === 1 ? `${amount} ${singular}` : `${amount} ${plural}`; }
export function classes(...c) { return c.filter(Boolean).join(" "); }
export function openUrl(url) { globalThis.__native.openUrl(String(url)); }
// Cinder: asks Phoenix to redraw its windows, so hooks like channelListName are asked again.
export function requestRedraw() { globalThis.__native.requestRedraw?.(); }
