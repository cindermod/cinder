// Node test: AlwaysTrust. The work is native (plugins/alwaysTrust/native.cpp: Phoenix's trusted-domain
// check answers true, its suspicious download check answers None), so this checks the definition is
// Vencord's (but for restartNeeded: Cinder reads the settings on each click) and that the native side
// is keyed to the same plugin name, settings and symbols the patcher finds (test_build_scans.py on
// each build).
// Run: node runtime/test/alwaystrust_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/alwaysTrust/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["AlwaysTrust", "Removes the annoying untrusted domain and suspicious file popup", ["zt", "Trwy"], ["Utility"]]);
const def = Plugin.settings.def;
check("Vencord's settings, on by default, no restart",
    [Object.keys(def), def.domain.default, def.file.default, def.domain.restartNeeded ?? false, def.file.restartNeeded ?? false],
    [["domain", "file"], true, true, false, false]);

const native = fs.readFileSync(path.join(R, "plugins/alwaysTrust/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name and its settings, read per call",
    [/static NativePatch reg\{"AlwaysTrust", start, true\}/.test(native),
        /cinder_plugin_enabled\("AlwaysTrust", false\) && cinder_setting_bool\("AlwaysTrust", key, true\)/.test(native),
        /if \(\(uint8_t\*\)_ReturnAddress\(\) == g_trusted_ret && on\("domain"\)\) return true;/.test(native), /if \(on\("file"\)\) \{\s*\*\(uint64_t\*\)out = ~0ull;/.test(native)],
    [true, true, true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
for (const sym of ["masked_link_trusted", "masked_link_download_warning"])
    check(`${sym}: looked up by the plugin and declared for the patcher (optional)`,
        [native.includes(`hook(exe, "${sym}", `), decls.includes(`("${sym}", "w", "")`)], [true, true]);
// The dialog's "trust this domain" asks the same check before saving the domain: only getOnClick's
// call (its return address) is answered, and the hook needs that address to be installed.
check("domain: only getOnClick's call is answered",
    [native.includes(`g_trusted_ret = cinder_symbol_opt("masked_link_trusted_ret");`), /if \(g_trusted_ret\)\s*hook\(exe, "masked_link_trusted"/.test(native),
        decls.includes(`("masked_link_trusted_ret", "w", "")`)], [true, true, true]);
check("off: Phoenix's own answers",
    [/return g_orig_trusted\(ctx, url, url_len\);/.test(native), /return g_orig_download\(out, url, url_len\);/.test(native)],
    [true, true]);

done();
