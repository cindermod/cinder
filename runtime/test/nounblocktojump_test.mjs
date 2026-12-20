// Node test: NoUnblockToJump. The work is native (plugins/noUnblockToJump/native.cpp: Phoenix's jump
// rejection check answers "allowed" while the plugin is on), so this checks the definition is
// Vencord's and that the native side is keyed to the same plugin name and the symbol the patcher
// finds (patcher/tests/test_no_unblock_to_jump.py on made-up code, test_build_scans.py on builds).
// Run: node runtime/test/nounblocktojump_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/noUnblockToJump/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags, Plugin.settings ?? null],
    ["NoUnblockToJump", "Allows you to jump to messages of blocked or ignored users and likely spammers without unblocking them", ["Rini"], ["Utility"], null]);

const native = fs.readFileSync(path.join(R, "plugins/noUnblockToJump/native.cpp"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("native side registered (portable) under the plugin's name, its flag read again when the settings change",
    [/static NativePatch reg\{"NoUnblockToJump", start, true\}/.test(native),
        /unsigned g = cinder_settings_generation\(\);/.test(native),
        native.includes(`cinder_plugin_enabled("NoUnblockToJump", false)`)],
    [true, true, true]);
check("jump_rejection_for_message: hooked when found, declared for the patcher (optional, Windows)",
    [/if \(!cinder_symbol_opt\("jump_rejection_for_message"\)\) \{[\s\S]*?return;\s*\}\s*cinder_hook\("jump_rejection_for_message", /.test(native),
        decls.includes(`("jump_rejection_for_message", "w", "")`)],
    [true, true]);
// On: allowed (the enum's niche tag in the first qword, the same write Phoenix's own allowed path
// makes), without calling Phoenix's check (it would build the author's name for the dialog).
// Off: Phoenix's answer.
const hook = native.match(/void\* __fastcall check_hook\(void\* out, void\* store, void\* message\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
check("on: answers allowed without asking Phoenix",
    [/if \(enabled\(\)\) \{[\s\S]*?\*\(uint64_t\*\)out = kAllowed;\s*return out;\s*\}/.test(hook),
        native.includes("constexpr uint64_t kAllowed = 0x8000000000000000ull;"),
        hook.split("if (enabled())")[1]?.split("return out;")[0].includes("g_orig") ?? true],
    [true, true, false]);
check("off: Phoenix's own answer", /\n\s*return g_orig\(out, store, message\);\s*$/.test(hook), true);
check("the allowed tag is the one the finder checks the check writes",
    fs.readFileSync(path.join(R, "../patcher/phxpatch.py"), "utf8").includes(`stored == {0x8000000000000000, 0x8000000000000001, 0x8000000000000002}`), true);
done();
