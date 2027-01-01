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
for (const [sym, on] of [["typing_dots_anim", "wl"], ["typing_dots_anim_r9", "w"], ["typing_dots_anim_ret", "wl"], ["typing_dots_leaf_ret", "l"]])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), decls.includes(`("${sym}", "${on}", "")`)], [true, true]);
// Only the dots' own call is changed: the pre-hook compares the return address, then swaps the
// stub's saved register with the spec (rdx, or r9 for typing_dots_anim_r9) for a copy of Phoenix's own 0x50-byte spec with the Duration at +0
// zeroed and the three-state value at +0x10 set to its first state (nanos at +0x18 = 1e9).
check("changes only the dots' call site", /\*\(uint8_t\*\*\)entry_rsp != g_ret \|\| !cinder_plugin_enabled\("NoTypingAnimation", false\)\) return;/.test(native), true);
check("copies Phoenix's whole spec (0x50 bytes) from the saved register",
    [/constexpr size_t kSpec = 0x50;/.test(native), /uintptr_t\* spec = \(uintptr_t\*\)\(entry_rsp - g_saved\);/.test(native),
     /memcpy\(t_spec, spec, kSpec\);/.test(native)], [true, true, true]);
check("overrides only the two exit fields, then swaps the pointer",
    [/memcpy\(t_spec \+ 0x00, &secs, 8\);/.test(native), /memcpy\(t_spec \+ 0x08, &nanos, 4\);/.test(native),
     /first_state = 1000000000;/.test(native), /memcpy\(t_spec \+ 0x18, &first_state, 4\);/.test(native),
     /\*spec = \(uintptr_t\)still\(\(const void\*\)\*spec\);/.test(native), /const uint64_t secs = 0;/.test(native) && /const uint32_t nanos = 0,/.test(native)],
    [true, true, true, true, true, true]);
check("rdx is 0x10 below the return address, r9 is 0x20",
    [/uintptr_t g_saved = 0x10;/.test(native), /if \(in_r9\) g_saved = 0x20;/.test(native)], [true, true]);
// core/prehook.cpp pushes rcx, rdx, r8, r9 first, so rdx is saved at entry_rsp - 0x10 and r9 at entry_rsp - 0x20.
const pre = fs.readFileSync(path.join(R, "core/prehook.cpp"), "utf8");
check("prehook stub saves rdx second (entry_rsp - 0x10) and r9 fourth (entry_rsp - 0x20)", /emit\(\{0x51, 0x52, 0x41, 0x50, 0x41, 0x51\}\);\s+\/\/ push rcx, rdx, r8, r9/.test(pre), true);

done();
