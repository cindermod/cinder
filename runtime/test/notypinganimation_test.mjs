// Node test: NoTypingAnimation. The work is native (plugins/noTypingAnimation/native.cpp: the typing
// dots' call to gpui's animation driver gets a spec that takes its no-animation exit), so this checks the definition is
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
for (const sym of ["typing_dots_anim", "typing_dots_anim_ret"])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), decls.includes(`("${sym}", "w", "")`)], [true, true]);
// Only the dots' own call is changed: the pre-hook compares the return address, then swaps the
// stub's saved rdx (the spec) for the no-animation one: Duration 0, then None (nanos niche 1e9).
check("changes only the dots' call site", /\*\(uint8_t\*\*\)entry_rsp != g_ret \|\| !cinder_plugin_enabled\("NoTypingAnimation", false\)\) return;/.test(native), true);
check("swaps the saved rdx for the no-animation spec", /\*\(uintptr_t\*\)\(entry_rsp - 0x10\) = \(uintptr_t\)&g_no_animation/.test(native), true);
check("no-animation spec: zero Duration, then None", /uint64_t secs = 0;[\s\S]*uint32_t nanos = 0[\s\S]*uint32_t opt_nanos = 1000000000/.test(native), true);
// core/prehook.cpp pushes rcx, rdx, r8, r9 first, so rdx is saved at entry_rsp - 0x10.
const pre = fs.readFileSync(path.join(R, "core/prehook.cpp"), "utf8");
check("prehook stub saves rdx second (entry_rsp - 0x10)", /emit\(\{0x51, 0x52, 0x41, 0x50, 0x41, 0x51\}\);\s+\/\/ push rcx, rdx, r8, r9/.test(pre), true);

done();
