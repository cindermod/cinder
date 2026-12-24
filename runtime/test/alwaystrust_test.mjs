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
        /if \(from == g_domain_ret \|\| \(g_domain_ret2 && from == g_domain_ret2\)\) \{\s*if \(settings\(\) & kDomain\) \{\s*log_once\(g_logged_domain, [\s\S]*?\);\s*return true;/.test(native)],
    [true, true, true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
for (const sym of ["masked_link_domain_trusted", "masked_link_download_warning"])
    check(`${sym}: hooked by the plugin and declared for the patcher (optional)`,
        [native.includes(`cinder_hook("${sym}", `), decls.includes(`("${sym}", "wl", "")`)], [true, true]);
// The dialog's "trust this domain" asks the same check before saving the domain: only getOnClick's
// calls (their return addresses; a second one on 2.0.101989) are answered, and the hook needs the
// first to be installed. The trusted-protocol check is not hooked (Vencord leaves it alone).
check("domain: only getOnClick's calls of the domain check are answered",
    [native.includes(`g_domain_ret = cinder_symbol_opt("masked_link_domain_trusted_ret");`),
        native.includes(`g_domain_ret2 = cinder_symbol_opt("masked_link_domain_trusted_ret2");`),
        /if \(g_domain_ret\)\s*cinder_hook\("masked_link_domain_trusted"/.test(native),
        decls.includes(`("masked_link_domain_trusted_ret", "wl", "")`), decls.includes(`("masked_link_domain_trusted_ret2", "wl", "")`),
        native.includes(`return g_orig_trusted(ctx, url, url_len, key);`), /cinder_hook\("masked_link_trusted"/.test(native)],
    [true, true, true, true, true, true, false]);
// file: as in Vencord, getOnClick's and the attachment classifier's calls of the download check are
// answered with no warning, with no check of how the link was reached (no stack walk); the check's
// other callers keep Phoenix's answer. Without either return address the hook is not installed.
check("file: getOnClick's and the attachment classifier's calls of the download check are answered, nothing else",
    [native.includes(`g_download_ret = cinder_symbol_opt("masked_link_download_ret");`),
        decls.includes(`("masked_link_download_ret", "wl", "")`)
            && native.includes(`g_download_attachment_ret = cinder_symbol_opt("masked_link_download_attachment_ret");`)
            && decls.includes(`("masked_link_download_attachment_ret", "wl", "")`),
        /bool attachment = g_download_attachment_ret && from == g_download_attachment_ret;\s*if \(from == g_download_ret \|\| attachment\) \{\s*if \(settings\(\) & kFile\) \{[\s\S]*?\);\s*uint64_t\* o = \(uint64_t\*\)out;[^\n]*\n\s*o\[0\] = ~0ull;\s*o\[1\] = 0;\s*o\[2\] = 0;\s*return out;/.test(native),
        /if \(g_download_ret \|\| g_download_attachment_ret\)\s*cinder_hook\("masked_link_download_warning"/.test(native),
        /RtlCaptureStackBackTrace|frame_above|click_classify_ret|attachment_click_ret/.test(native + decls)],
    [true, true, true, true, false]);
check("off: Phoenix's own answers",
    [/return g_orig_trusted\(ctx, url, url_len, key\);/.test(native), /return g_orig_download\(out, url, url_len\);/.test(native)],
    [true, true]);

done();
