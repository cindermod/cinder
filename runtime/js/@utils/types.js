/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/types.ts
const C = globalThis.__cinder;
export default C.definePlugin;
export const definePlugin = C.definePlugin;
export const OptionType = C.OptionType;
export const StartAt = Object.freeze({ Init: "Init", DOMContentLoaded: "DOMContentLoaded", WebpackReady: "WebpackReady" });
export const ReporterTestable = Object.freeze({ None: 2, Start: 4, Patches: 8, FluxEvents: 16 });
export function defineDefault(value) { return value; }
export function makeRange(start, end, step = 1) {
    const ranges = [];
    for (let value = start; value <= end; value += step) ranges.push(Math.round(value * 100) / 100);
    return ranges;
}
