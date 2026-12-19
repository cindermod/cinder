// Node test: ImageLink. The work is native (plugins/imageLink/native.cpp: Phoenix's check for
// hiding a message's lone image link answers false), so this checks the definition is Vencord's
// and that the native side is keyed to the same plugin name and to the symbol the patcher finds
// (patcher/tests/test_image_link.py checks the finder; test_build_scans.py on each build).
// Run: node runtime/test/imagelink_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/imageLink/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["ImageLink", "Never hide image links in messages, even if it's the only content", ["Kyuuhachi", "Sqaaakoi"],
        ["Media", "Appearance"]]);
check("no settings (as Vencord's)", Plugin.settings ?? Plugin.options ?? null, null);

const native = fs.readFileSync(path.join(R, "plugins/imageLink/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"ImageLink", start, true\}/.test(native), /cinder_plugin_enabled\("ImageLink", false\)\) return false;/.test(native)],
    [true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("msg_image_link_hide: looked up by the plugin and declared for the patcher",
    [native.includes(`cinder_symbol_opt("msg_image_link_hide")`), decls.includes(`("msg_image_link_hide", "w", "")`)], [true, true]);
// Off, the hook hands every argument to Phoenix's own check (six: four in registers, two on the stack).
check("off: Phoenix's own answer", /return g_orig\(content, content_len, embeds, embeds_len, a5, a6\);/.test(native), true);

done();
