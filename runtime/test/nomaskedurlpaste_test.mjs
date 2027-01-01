// Node test: NoMaskedUrlPaste. The work is native (plugins/noMaskedUrlPaste/native.cpp: the rich text
// editors' paste-a-link hook answers None, "not a link", so a link pasted over a selection goes in
// as it is), so this checks the definition is Vencord's and that the native side is keyed to the
// same plugin name and to the symbol the patcher finds (patcher/tests/test_masked_link_paste.py
// checks the finder on each build).
// Run: node runtime/test/nomaskedurlpaste_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/noMaskedUrlPaste/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["NoMaskedUrlPaste", "Pasting a link while having text selected will not paste as masked URL", ["CatNoir"], ["Chat", "Utility"]]);
check("no settings (as Vencord's)", Plugin.settings ?? Plugin.options ?? null, null);

const native = fs.readFileSync(path.join(R, "plugins/noMaskedUrlPaste/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"NoMaskedUrlPaste", start, true\}/.test(native), /cinder_plugin_enabled\("NoMaskedUrlPaste", false\)/.test(native)],
    [true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("masked_link_paste: looked up by the plugin and declared for the patcher",
    [native.includes('cinder_symbol_opt("masked_link_paste")'), decls.includes('("masked_link_paste", "wl", "")')], [true, true]);
// None is the String capacity niche, -1 in out's first word, as the function writes it itself.
check("answers None and returns out", /\*\(int64_t\*\)out = -1;[^\n]*\n\s*return out;/.test(native), true);
check("off: the original with every argument", /return g_masked\(out, sel, sel_len, pasted, pasted_len, a6, a7\);/.test(native), true);

done();
