/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/PluginManager.ts, the lookups plugins use on each other.
import { notHere } from "cinder/missing";
const C = globalThis.__cinder;

// plugins.<Name>: the definePlugin() object of a loaded plugin (Vencord: Vencord.Plugins.plugins).
export const plugins = new Proxy({}, {
    get: (_, name) => typeof name === "string" ? C.plugins.find(p => p.name === name) : undefined,
    has: (_, name) => C.plugins.some(p => p.name === name),
    ownKeys: () => C.plugins.map(p => p.name),
    getOwnPropertyDescriptor: (_, name) => {
        const p = C.plugins.find(p => p.name === name);
        return p ? { value: p, enumerable: true, configurable: true } : undefined;
    },
});

export function isPluginEnabled(name) {
    const p = C.plugins.find(p => p.name === name);
    return !!p && C.isEnabled(p);
}

// Whether a setting of definePluginSettings() is shown, and can be changed, now.
const answer = (settings, value) => Boolean(typeof value === "function" ? value.call(settings) : value);
export const isSettingHidden = (settings, setting) => answer(settings, setting.hidden);
export const isSettingDisabled = (settings, setting) => answer(settings, setting.disabled);
export const hasAnyVisibleSettings = ({ settings }) => !!settings && Object.values(settings.def).some(s => !isSettingHidden(settings, s));
export function startPlugin() { notHere("startPlugin", "plugins are switched on in Cinder's settings"); return false; }
export function stopPlugin() { notHere("stopPlugin", "plugins are switched off in Cinder's settings"); return false; }
