// Node test: AlwaysTrust. The work is native (plugins/alwaysTrust/native.cpp: Phoenix's trusted-domain
// check answers true, its suspicious download check answers None), so this checks the definition is
// Vencord's (but for restartNeeded: Cinder reads the settings again when they change) and that the native side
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
check("native side registered and gated under the plugin's name and its settings, read again when they change",
    [/static NativePatch reg\{"AlwaysTrust", start, true\}/.test(native),
        /unsigned g = cinder_settings_generation\(\);/.test(native),
        /if \(cinder_plugin_enabled\("AlwaysTrust", false\)\) \{\s*if \(cinder_setting_bool\("AlwaysTrust", "domain", true\)\) v \|= kDomain;\s*if \(cinder_setting_bool\("AlwaysTrust", "file", true\)\) v \|= kFile;/.test(native),
        /if \(from == g_trusted_ret\) \{\s*if \(settings\(\) & kDomain\) \{\s*log_once\(g_logged_domain, [\s\S]*?\);\s*return true;/.test(native)],
    [true, true, true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
for (const sym of ["masked_link_trusted", "masked_link_download_warning"])
    check(`${sym}: hooked by the plugin and declared for the patcher (optional)`,
        [native.includes(`cinder_hook("${sym}", `), decls.includes(`("${sym}", "w", "")`)], [true, true]);
// The dialog's "trust this domain" asks the same check before saving the domain: only getOnClick's
// call (its return address) is answered, and the hook needs that address to be installed.
check("domain: only getOnClick's call is answered",
    [native.includes(`g_trusted_ret = cinder_symbol_opt("masked_link_trusted_ret");`), /if \(g_trusted_ret\)\s*cinder_hook\("masked_link_trusted"/.test(native),
        decls.includes(`("masked_link_trusted_ret", "w", "")`)], [true, true, true]);
// file: only links a user clicked in chat skip the warning, unlike Vencord's. getOnClick's call is
// answered only with the chat link click two frames up (the link warning modal asks getOnClick too,
// for links other paths hand it); the attachment classifier's only with the attachment link click
// one frame up. The stack is walked only on those calls, 8 frames deep. Each is optional, and with
// neither the hook is not installed.
check("file: only a chat click's getOnClick call and an attachment click's classifier call are answered",
    [["masked_link_download_ret", "masked_link_click_classify_ret", "masked_link_download_attachment_ret",
        "masked_link_attachment_click_ret"]
        .every(sym => native.includes(`cinder_symbol_opt("${sym}")`) && decls.includes(`("${sym}", "w", "")`)),
        /bool chat = from == g_download_ret && g_click_classify_ret;\s*bool attachment = from == g_download_attachment_ret && g_attachment_click_ret;\s*if \(\(chat \|\| attachment\) && \(settings\(\) & kFile\)\) \{\s*bool clicked = chat \? frame_above\(from, 2, g_click_classify_ret\) : frame_above\(from, 1, g_attachment_click_ret\);/.test(native),
        /void\* frames\[8\];\s*USHORT n = RtlCaptureStackBackTrace\(0, 8, frames, nullptr\);\s*for \(USHORT i = 0; i \+ up < n; i\+\+\)\s*if \(\(uint8_t\*\)frames\[i\] == ret\) return \(uint8_t\*\)frames\[i \+ up\] == want;\s*return false;/.test(native),
        /if \(clicked\) \{\s*log_once\(g_logged_file, [\s\S]*?\);\s*uint64_t\* o = \(uint64_t\*\)out;[^\n]*\n\s*o\[0\] = ~0ull;\s*o\[1\] = 0;\s*o\[2\] = 0;/.test(native),
        /if \(\(g_download_ret && g_click_classify_ret\) \|\| \(g_download_attachment_ret && g_attachment_click_ret\)\)\s*cinder_hook\("masked_link_download_warning"/.test(native)],
    [true, true, true, true, true]);
check("off: Phoenix's own answers",
    [/return g_orig_trusted\(ctx, url, url_len\);/.test(native), /return g_orig_download\(out, url, url_len\);/.test(native)],
    [true, true]);

done();
