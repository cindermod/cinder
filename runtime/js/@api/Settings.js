/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Settings.ts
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
            set(_, key, value) {
                const ok = C.saveSetting(plugin, key, JSON.stringify(value ?? null));
                if (ok && key !== "enabled") C.redrawPluginRows(plugin);
                return ok;
            },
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
        return { chatBarButtons: {}, messagePopoverButtons: {}, headerBarButtons: {}, ...saved };
    },
});
export function setUiElement(kind, id, enabled) {
    const all = Settings.uiElements;
    all[kind] = { ...all[kind], [id]: { ...all[kind]?.[id], enabled } };
    N.settingSet("Cinder", "uiElements", JSON.stringify(all));
}
export function useSettings() { return Settings; }

// Vencord's PlainSettings: only what is saved, without the defaults, and nothing hears of a change. A plugin that has nothing
// saved isn't in it. What is changed in it is saved at once here.
const savedOf = plugin => {
    const raw = typeof plugin === "string" ? N.pluginSettings(plugin) : undefined;
    const saved = Object.entries(raw === undefined ? {} : JSON.parse(raw)).filter(([, value]) => value !== null);   // (null: taken away)
    return saved.length ? Object.fromEntries(saved) : undefined;
};
// The switch of a plugin is the user's: it can go with everything else, but nothing here sets it.
function writePlain(plugin, value) {
    if (typeof plugin !== "string") return false;
    const old = savedOf(plugin) ?? {};
    for (const key of new Set([...Object.keys(old), ...Object.keys(value ?? {})])) {
        if (key === "enabled" && value) continue;
        const text = JSON.stringify(value?.[key] ?? null);
        if (text !== JSON.stringify(old[key] ?? null)) N.settingSet(plugin, key, text);
    }
    return true;
}
export const PlainSettings = {
    plugins: new Proxy({}, {
        get(_, plugin) {
            const saved = savedOf(plugin);
            return saved && C.savingProxy(saved, () => writePlain(plugin, saved));
        },
        set: (_, plugin, value) => writePlain(plugin, value),
        deleteProperty: (_, plugin) => writePlain(plugin, null),
        has: (_, plugin) => savedOf(plugin) !== undefined,
    }),
    get notifications() { return { ...Settings.notifications }; },
    get uiElements() { return Settings.uiElements; },
};

// Vencord's SettingsStore: who wants to hear when a plugin's setting changes, whether the plugin or its settings page changed
// it. A path is "plugins.<Plugin>.<setting>"; a change inside of an object is one of the whole setting. The switch of a
// plugin and Cinder's own settings tell nobody.
const every = new Set(), atPath = new Map(), atPrefix = new Map();   // callbacks, each run as the plugin that added it
function changed(plugin, key) {
    const path = `plugins.${plugin}.${key}`;
    const tell = (cbs, ...args) => {
        for (const cb of [...cbs ?? []]) try { C.callOwned(cb, undefined, ...args); } catch (e) { C.report?.("a settings listener", e); }
    };
    const value = Settings.plugins[plugin][key];
    tell(every, PlainSettings, path);
    tell(atPath.get(path), value);
    for (const prefix of ["plugins", `plugins.${plugin}`, path]) tell(atPrefix.get(prefix), value, path);
}
function listen(cbs, cb) {
    C.settingSaved = changed;
    cbs.add(C.claim(cb));
}
const listenAt = (all, path, cb) => listen(all.get(path) ?? all.set(path, new Set()).get(path), cb);
function forget(all, path, cb) {
    const cbs = all.get(path);
    if (cbs?.delete(cb) && !cbs.size) all.delete(path);
}
C.removed?.add(name => {
    for (const cbs of [every, ...atPath.values(), ...atPrefix.values()]) for (const cb of [...cbs]) if (C.isOf(cb, name)) cbs.delete(cb);
});
export const SettingsStore = {
    store: Settings,
    plain: PlainSettings,
    addGlobalChangeListener(cb) { listen(every, cb); },
    removeGlobalChangeListener(cb) { every.delete(cb); },
    addChangeListener(path, cb) { listenAt(atPath, path, cb); },
    removeChangeListener(path, cb) { forget(atPath, path, cb); },
    addPrefixChangeListener(prefix, cb) { listenAt(atPrefix, prefix, cb); },
    removePrefixChangeListener(prefix, cb) { forget(atPrefix, prefix, cb); },
    // Vencord saves what was changed in plain with this. Here it is saved already.
    markAsChanged() { for (const cb of [...every]) C.callOwned(cb, undefined, PlainSettings, ""); },
};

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
    // An import can arrive later, even when there was nothing to move at startup.
    const all = C.renamedPluginSettings ??= new Map();
    if (!all.has(pluginName)) all.set(pluginName, new Map());
    all.get(pluginName).set(oldSetting, newSetting);
    const old = N.settingGet(pluginName, oldSetting);
    if (old === undefined || N.settingGet(pluginName, newSetting) !== undefined) return;
    N.settingSet(pluginName, newSetting, old);
    N.settingSet(pluginName, oldSetting, "null");
    console.info(`Settings: moved ${pluginName}.${oldSetting} to ${newSetting}`);
}
