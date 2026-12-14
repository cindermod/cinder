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
