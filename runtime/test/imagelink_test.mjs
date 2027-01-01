// Node test: ImageLink. The work is native (plugins/imageLink/native.cpp: Phoenix's check for
// hiding a message's lone image link, and the reply quote's copy of it, answer false), so this
// checks the definition is Vencord's and that the native side is keyed to the same plugin name and
// to the symbols the patcher finds (patcher/tests/test_image_link.py checks the finders;
// test_build_scans.py on each build).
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
for (const sym of ["msg_image_link_hide", "msg_image_link_reply"])
    check(`${sym}: looked up by the plugin and declared for the patcher (optional)`,
        [native.includes(`hook(exe, cinder_symbol_opt("${sym}"), `), decls.includes(`("${sym}", "wl", "")`)], [true, true]);
check("the reply quote's copy is gated under the plugin's name too",
    /reply_hook\(void\* message\) \{\s*if \(cinder_plugin_enabled\("ImageLink", false\)\) return false;\s*return g_orig_reply\(message\);/.test(native), true);
// Phoenix's own first test (not exactly one embed: false) comes before the settings lookup.
check("one embed tested first", /\{\s*\/\/[^\n]*\n\s*if \(embeds_len != 1\) return false;\s*if \(cinder_plugin_enabled/.test(native), true);
// Off, the hook hands every argument to Phoenix's own check (six: four in registers, two on the stack).
check("off: Phoenix's own answer", /return g_orig\(content, content_len, embeds, embeds_len, a5, a6\);/.test(native), true);

done();
