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
                return raw === undefined ? undefined : JSON.parse(raw);
            },
            set: (_, key, value) => N.settingSet(plugin, key, JSON.stringify(value ?? null)),
        }),
    }),
};
export function useSettings() { return Settings; }

// Vencord: migratePluginSettings(name, ...oldNames). For a renamed plugin: when there are no
// settings under the new name yet, copy the first old name's settings (enabled state included).
// Call it at the top of the plugin's module, before definePlugin.
export function migratePluginSettings(name, ...oldNames) {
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
