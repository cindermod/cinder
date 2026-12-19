// Node test: @api/Assets (asset overrides, core/asset_overrides.cpp) and ColorSighted. The API
// hands every JS override at once to __native.assetOverrides, as JSON {path: {path} | {data}};
// ColorSighted's overrides are native (static AssetOverride registrations in its native.cpp, in
// before Phoenix's first frame when the plugin is on), checked here against Vencord's four masks.
// Run: node runtime/test/assets_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const sent = [];
let supported = true, windows = true;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    assetOverridesPlatform: () => windows,
    assetOverrides: json => {
        if (json === undefined) return supported;
        sent.push(JSON.parse(json));
        return supported;
    },
}, { allowErrors: false });
const [api, { default: Plugin }] = await bundle(["js/@api/Assets.js", "plugins/colorSighted/index.ts"]);
C.sync();
const last = () => sent[sent.length - 1];
const threw = fn => { try { fn(); return false; } catch { return true; } };

check("supported / platform, as the native side says", [api.assetOverridesSupported(), api.assetOverridesPlatformSupported()], [true, true]);
check("a path: sent as { path }", [api.addAssetOverride("mana/status-idle.svg", "mana/status-online.svg"), last()],
    [true, { "mana/status-idle.svg": { path: "mana/status-online.svg" } }]);
api.addAssetOverride("icons/Star.svg", { data: "<svg/>" });
check("data: sent with the others, every one at once", last(), {
    "mana/status-idle.svg": { path: "mana/status-online.svg" }, "icons/Star.svg": { data: "<svg/>" },
});
api.addAssetOverride("mana/status-idle.svg", { path: "mana/status-dnd.svg" });
check("the same path again: replaced", last()["mana/status-idle.svg"], { path: "mana/status-dnd.svg" });
api.removeAssetOverride("icons/Star.svg");
check("removed: sent without it", last(), { "mana/status-idle.svg": { path: "mana/status-dnd.svg" } });
const n = sent.length;
api.removeAssetOverride("never/added.svg");
check("removing one never added sends nothing", sent.length, n);
check("bad arguments throw", [threw(() => api.addAssetOverride("", "x")), threw(() => api.addAssetOverride("a", {})),
    threw(() => api.addAssetOverride("a", "a")), threw(() => api.addAssetOverride("a", { data: "" }))], [true, true, true, true]);
check("size limits checked in JS", [threw(() => api.addAssetOverride("p".repeat(513), "x")), threw(() => api.addAssetOverride("a", "é".repeat(257))),
    threw(() => api.addAssetOverride("a", { data: "x".repeat((8 << 20) + 1) }))], [true, true, true]);
// Overrides are their plugin's: another plugin's remove leaves them; the later add of a path wins.
const as = (owner, fn) => C.runAs(owner, fn);
as("PluginA", () => api.addAssetOverride("mana/status-offline.svg", "mana/status-online.svg"));
as("PluginB", () => api.addAssetOverride("mana/status-offline.svg", "mana/status-dnd.svg"));
check("two plugins on one path: the later add wins", last()["mana/status-offline.svg"], { path: "mana/status-dnd.svg" });
check("another plugin's remove of a path it never added: nothing", as("PluginC", () => api.removeAssetOverride("mana/status-offline.svg")), false);
as("PluginB", () => api.removeAssetOverride("mana/status-offline.svg"));
check("B removed its own: A's is back", last()["mana/status-offline.svg"], { path: "mana/status-online.svg" });
as("PluginA", () => api.removeAssetOverride("mana/status-offline.svg"));
api.removeAssetOverride("mana/status-idle.svg");
check("all removed: an empty set", last(), {});
supported = false; windows = false;
check("unsupported build / platform", [api.assetOverridesSupported(), api.assetOverridesPlatformSupported(), api.addAssetOverride("a", "b")], [false, false, false]);

check("ColorSighted: Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["ColorSighted", "Removes the colorblind-friendly icons from statuses, just like 2015-2017 Discord", ["lewisakura"], ["Appearance", "Accessibility"]]);
const native = fs.readFileSync(path.join(R, "plugins/colorSighted/native.cpp"), "utf8");
const swapped = [...native.matchAll(/static AssetOverride \w+\{"ColorSighted", "([^"]+)", "([^"]+)"\}/g)].map(m => [m[1], m[2]]);
check("ColorSighted: Vencord's four masks (idle, dnd, streaming, offline) read as the online one",
    swapped.sort(), ["dnd", "idle", "offline", "streaming"].map(s => [`mana/status-${s}.svg`, "mana/status-online.svg"]));
check("ColorSighted: its native side registered under the plugin's name", /static NativePatch reg\{"ColorSighted", start, true\}/.test(native), true);
const core = fs.readFileSync(path.join(R, "core/asset_overrides.cpp"), "utf8");
check("native overrides only for plugins on at start; the lookup itself takes no lock",
    [/if \(cinder_plugin_enabled\(s\.plugin, false\)\) g_native\.push_back/.test(core), /hook_get[\s\S]*?\r?\n}\r?\n/.exec(core)[0].includes("cinder_plugin_enabled"), /hook_get[\s\S]*?\r?\n}\r?\n/.exec(core)[0].includes("lock")], [true, false, false]);
const guarded = /struct Reader \{[\s\S]*?\r?\n    \}\r?\n/.exec(core)?.[0] ?? "";
check("the reader guard covers the table only, not Phoenix's own lookup", [guarded.length > 0, guarded.includes("g_orig")], [true, false]);
check("a replacement missing from the bundle loads the asset as it is", /if \(out\[0\] != kNotFound\) return out;[^\n]*\r?\n    \}\r?\n    return g_orig\(out, bundle, path, len\);/.test(core), true);
const vp = fs.readFileSync(path.join(R, "core/vpcore.cpp"), "utf8");
check("the hook goes in with the early hooks, before the first frame", /loading_quotes_install\(\);\s+asset_overrides_install\(\);/.test(vp), true);

done();
