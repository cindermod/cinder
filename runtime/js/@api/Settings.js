/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Settings.ts
import { noFunction } from "cinder/missing";
const C = globalThis.__cinder;
const N = globalThis.__native;
export const definePluginSettings = C.definePluginSettings;

// Settings.plugins.<Plugin>.<key>, read-through to settings.json.
export const Settings = {
    plugins: new Proxy({}, {
        get: (_, plugin) => typeof plugin !== "string" ? undefined : new Proxy({}, {
            get: (_, key) => {
                if (typeof key !== "string") return undefined;
                if (key === "enabled") {
                    const p = C.plugins.find(p => p.name === plugin);
                    return p ? C.isEnabled(p) : N.pluginEnabled(plugin, false);
                }
                const raw = N.settingGet(plugin, key);
                return raw === undefined ? undefined : C.readSetting(plugin, key, JSON.parse(raw));
            },
            set: (_, key, value) => N.settingSet(plugin, key, JSON.stringify(value ?? null)),
        }),
    }),
};
// Vencord's Settings.notifications (the "Notification Style" select on Cinder's settings page).
const NOTIFICATION_DEFAULTS = { timeout: 5000, position: "bottom-right", useNative: "not-focused", logLimit: 50 };
Object.defineProperty(Settings, "notifications", {
    enumerable: true,
    get() {
        const raw = N.settingGet("Cinder", "notifications");
        let saved = {};
        try { saved = raw === undefined ? {} : JSON.parse(raw) ?? {}; } catch { }
        return new Proxy({ ...NOTIFICATION_DEFAULTS, ...saved }, {
            set(t, k, v) {
                t[k] = v;
                const { ...all } = t;
                N.settingSet("Cinder", "notifications", JSON.stringify(all));
                return true;
            },
        });
    },
});
// Vencord's Settings.uiElements: { chatBarButtons: { <id>: { enabled } }, messagePopoverButtons: ... },
// saved as Cinder's "uiElements" setting. Changes go through setUiElement.
Object.defineProperty(Settings, "uiElements", {
    enumerable: true,
    get() {
        let saved = {};
        try { saved = JSON.parse(N.settingGet("Cinder", "uiElements") ?? "{}") ?? {}; } catch { }
        return { chatBarButtons: {}, messagePopoverButtons: {}, ...saved };
    },
});
export function setUiElement(kind, id, enabled) {
    const all = Settings.uiElements;
    all[kind] = { ...all[kind], [id]: { ...all[kind]?.[id], enabled } };
    N.settingSet("Cinder", "uiElements", JSON.stringify(all));
}
// Vencord's settings without defaults, and the store around them. Here a change is saved when it is made.
export const PlainSettings = Settings;
export const SettingsStore = {
    store: Settings, plain: Settings, markAsChanged() { },
    addChangeListener: noFunction("SettingsStore.addChangeListener"), removeChangeListener() { },
    addGlobalChangeListener: noFunction("SettingsStore.addGlobalChangeListener"), removeGlobalChangeListener() { },
};
export function useSettings() { return Settings; }

// Cinder: what is saved for a setting, as it is (undefined: nothing). For moving over a value from when the setting was
// of another kind: settings.store gives the default for one the option can't have now.
export function savedValue(pluginName, setting) {
    const raw = N.settingGet(pluginName, setting);
    return raw === undefined ? undefined : JSON.parse(raw);
}

// Vencord: migratePluginSettings(name, ...oldNames). For a renamed plugin: when there are no
// settings under the new name yet, copy the first old name's settings (enabled state included).
// Call it at the top of the plugin's module, before definePlugin.
export function migratePluginSettings(name, ...oldNames) {
    for (const old of oldNames) (C.renamedPlugins ??= new Map()).set(old, name);   // for an import (cinder/vencordImport)
    if (N.pluginSettings(name) !== undefined) return;
    for (const old of oldNames) {
        const raw = N.pluginSettings(old);
        if (raw === undefined) continue;
        for (const [key, value] of Object.entries(JSON.parse(raw)))
            N.settingSet(name, key, JSON.stringify(value));
        console.info(`Settings: moved ${old}'s settings to ${name}`);
        return;
    }
}

// Vencord: migratePluginSetting(pluginName, oldSetting, newSetting). For a renamed setting: when
// the plugin has a value under the old key and none under the new one, move it over.
export function migratePluginSetting(pluginName, oldSetting, newSetting) {
    const old = N.settingGet(pluginName, oldSetting);
    if (old === undefined || N.settingGet(pluginName, newSetting) !== undefined) return;
    N.settingSet(pluginName, newSetting, old);
    N.settingSet(pluginName, oldSetting, "null");
    console.info(`Settings: moved ${pluginName}.${oldSetting} to ${newSetting}`);
}
