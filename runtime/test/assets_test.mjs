// Node test: @api/Assets (asset overrides, core/asset_overrides.cpp). The API hands every JS
// override at once to __native.assetOverrides, as JSON {path: {path} | {data}}; native overrides
// (static AssetOverride registrations) go in before Phoenix's first frame when their plugin is on.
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
const api = await bundle("js/@api/Assets.js");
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

const core = fs.readFileSync(path.join(R, "core/asset_overrides.cpp"), "utf8");
check("native overrides only for plugins on at start; the lookup itself takes no lock",
    [/if \(cinder_plugin_enabled\(s\.plugin, false\)\) g_native\.push_back/.test(core), /hook_get[\s\S]*?\r?\n}\r?\n/.exec(core)[0].includes("cinder_plugin_enabled"), /hook_get[\s\S]*?\r?\n}\r?\n/.exec(core)[0].includes("lock")], [true, false, false]);
const guarded = /struct Reader \{[\s\S]*?\r?\n    \}\r?\n/.exec(core)?.[0] ?? "";
check("the reader guard covers the table only, not Phoenix's own lookup", [guarded.length > 0, guarded.includes("g_orig")], [true, false]);
check("a replacement missing from the bundle loads the asset as it is", /if \(out\[0\] != kNotFound\) return out;[^\n]*\r?\n    \}\r?\n    return g_orig\(out, bundle, path, len\);/.test(core), true);
const vp = fs.readFileSync(path.join(R, "core/vpcore.cpp"), "utf8");
// What goes in before the first frame is in one function, and each system's early start calls it, as does vp_main when that
// didn't come to it. A part that only one of them puts in is missing on the other system (test/first_events_test.sh runs it on Linux).
const body = name => new RegExp(`\\nstatic [^\\n;]*\\b${name}\\([^\\n]*\\) \\{\\r?\\n([\\s\\S]*?)\\r?\\n\\}`).exec(vp)?.[1] ?? "";
const first = ["loading_quotes_install", "asset_overrides_install", "login_first_load", "theme_icons_early"];
check("the hooks for the first frame are in one function", first.map(f => body("first_frame_hooks").includes(`${f}();`)), [true, true, true, true]);
check("and put in nowhere else", first.map(f => vp.split(`${f}();`).length - 1), [1, 1, 1, 1]);
check("the login picture of the last start comes after the hook that shows it", body("first_frame_hooks").indexOf("asset_overrides_install();") < body("first_frame_hooks").indexOf("login_first_load();"), true);
check("Windows' early start, Linux's and vp_main call it, each after the session's hooks",
    [["early_hooks", "gateway_hooks(exe);"], ["session_hooks", "cinder_gateway_hooks_in("], ["vp_main", "\n    gateway_hooks(exe);"]].map(([f, before]) => {
        const b = body(f), at = b.indexOf(before);
        return at >= 0 && b.indexOf("first_frame_hooks();", at) > at;
    }), [true, true, true]);
check("on Linux vp_main does before the plugins are compiled, when session_hooks didn't come to it", /if \(hooks_allowed\(\)\) \{\s+gateway_hooks\(exe\);\s+first_frame_hooks\(\);/.test(vp), true);

done();
