// Node test: NoUnblockToJump. The work is native (plugins/noUnblockToJump/native.cpp: Phoenix's jump
// rejection check answers "allowed" while the plugin is on), so this checks the definition and
// that the native side is keyed to the same plugin name, the symbol the patcher finds and the tag
// it checks. The answer itself runs in test/nounblocktojump_check_test.cpp (check.h); the finder in
// patcher/tests/test_no_unblock_to_jump.py (made-up code) and test_build_scans.py (builds).
// Run: node runtime/test/nounblocktojump_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/noUnblockToJump/index.ts");

// Vencord's, plus what it means here: moderators' "Are you sure?" goes too, and Windows and Linux only.
check("Vencord's definition, with the moderator note and the platform", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags, Plugin.settings ?? null],
    ["NoUnblockToJump", "Allows you to jump to messages of blocked or ignored users and likely spammers without unblocking them. Also skips the \"Are you sure?\" moderators get for likely spammers. Not on macOS.", ["Rini"], ["Utility"], null]);

const native = fs.readFileSync(path.join(R, "plugins/noUnblockToJump/native.cpp"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("native side registered (portable) under the plugin's name, its flag read again when the settings change",
    [/static NativePatch reg\{"NoUnblockToJump", start, true\}/.test(native),
        /unsigned g = cinder_settings_generation\(\);/.test(native),
        native.includes(`cinder_plugin_enabled("NoUnblockToJump", false)`)],
    [true, true, true]);
check("jump_rejection_for_message: hooked when found, declared for the patcher (optional, Windows and Linux)",
    [/if \(!cinder_symbol_opt\("jump_rejection_for_message"\)\) \{[\s\S]*?return false;\s*\}\s*return cinder_hook\("jump_rejection_for_message", /.test(native),
        decls.includes(`("jump_rejection_for_message", "wl", "")`)],
    [true, true]);
// The hook gives check.h's answer, with the plugin's flag and Phoenix's check (what that answer does
// on and off is test/nounblocktojump_check_test.cpp's).
const hook = native.match(/void\* __fastcall check_hook\(void\* out, void\* store, void\* message\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
const checkH = fs.readFileSync(path.join(R, "plugins/noUnblockToJump/check.h"), "utf8");
check("the hook answers through check.h with the flag and Phoenix's check",
    [/bool on = enabled\(\);/.test(hook), /\n\s*return nutj::answer\(on, out, store, message, g_orig\);\s*$/.test(hook),
        checkH.includes("constexpr uint64_t kAllowed = 0x8000000000000000ull;")],
    [true, true, true]);
check("the allowed tag is the one the finder checks the check writes",
    fs.readFileSync(path.join(R, "../patcher/phxpatch.py"), "utf8").includes(`stored == {0x8000000000000000, 0x8000000000000001, 0x8000000000000002}`), true);
done();
