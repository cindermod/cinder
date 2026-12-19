// Node test: NoTypingAnimation. The work is native (plugins/noTypingAnimation/native.cpp: the typing
// dots' "focused" check answers false for the dots' own call), so this checks the definition is
// Vencord's and that the native side is keyed to the same plugin name and to the symbols the
// patcher finds (patcher/tests/test_typing_dots.py checks the finder on each build).
// Run: node runtime/test/notypinganimation_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/noTypingAnimation/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["NoTypingAnimation", "Disables the CPU-intensive typing dots animation", ["AutumnVN"], ["Appearance"]]);
check("no settings (as Vencord's)", Plugin.settings ?? Plugin.options ?? null, null);

const native = fs.readFileSync(path.join(R, "plugins/noTypingAnimation/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"NoTypingAnimation", start, true\}/.test(native), /cinder_plugin_enabled\("NoTypingAnimation", false\)/.test(native)],
    [true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
for (const sym of ["typing_dots_focused", "typing_dots_focused_ret"])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), decls.includes(`("${sym}", "w", "")`)], [true, true]);
// Only the dots' own call is changed: the hook compares the return address before answering.
check("answers false only for the dots' call site", /_ReturnAddress\(\) == g_ret && cinder_plugin_enabled/.test(native), true);

done();
