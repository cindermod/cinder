// Node test: the "accountpanel-above" slot on 2.0.101989 and on Linux, where the account panel is a frame region
// and no site. The work is native (ui/ui_inject.cpp user_panels_child: the slot goes into the panel's
// card column "user-panels-host" ahead of Discord's first card), so this checks the source: the call
// is redirected only where the account_panel site is gone and only after it is checked, nothing is
// added while the slot is empty, and the probe card stays off unless settings.json turns it on.
// patcher/tests/test_build_scans.py checks the finder (user_panels_child_call) on each build, on Linux
// scanner/tests/golden; accountpanel_native_test.cpp runs the install.
// Run: node runtime/test/userpanels_test.mjs
import fs from "node:fs";
import path from "node:path";
import { R, check, done } from "./harness.mjs";

const inject = fs.readFileSync(path.join(R, "ui/ui_inject.cpp"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
const fn = name => inject.replace(/\r\n/g, "\n").match(new RegExp(`\\n[^\\n]*\\b${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";

check("declared for the patcher on Windows and Linux, optional; its target of its own only on Linux",
    [`("user_panels_child_call", "wl", "")`, `("user_panels_child", "l", "")`].map(d => decls.includes(d)), [true, true]);
check("installed only where the account_panel site is not hooked",
    [/if \(g_account_hooked\)\s+vp_log\([^;]*\);\s+else if \(!native_page_ready\(\)\)\s+vp_log\([^;]*\);\s+else\s+g_account_cards = user_panels_install\(exe\);/.test(inject), /if \(st == MH_OK && strcmp\(s\.name, "account_panel"\) == 0\) \{\s+g_account_hooked = true;/.test(inject)].every(Boolean), true);
const install = fn("user_panels_install");
check("the call is checked to go to ui_child_any (Linux: user_panels_child) before it is changed",
    [/#ifdef __linux__[^#]*cinder_symbol_opt\("user_panels_child"\);\n#else[^#]*cinder_symbol_opt\("ui_child_any"\);\n#endif/.test(install),
        /if \(panel_call_target\(at, &bytes\) != child\) \{/.test(install)], [true, true]);
const target = fn("panel_call_target");
check("only `call rel32` on Windows, also a call through a pointer on Linux",
    [/if \(at\[0\] == 0xe8\) \{ \*bytes = 5; return at \+ 5 \+/.test(target), target.indexOf("0xff && at[1] == 0x15") > target.indexOf("#ifdef __linux__")], [true, true]);
check("the original is set before the call is redirected",
    install.indexOf("g_cards_child = (CardChildFn)child;") > 0 &&
    install.indexOf("g_cards_child = (CardChildFn)child;") < install.indexOf("*(volatile int32_t*)(at + 1) = rel32;"), true);
check("the thunk must be within rel32 reach", /if \(rel != \(int32_t\)rel\) \{/.test(install), true);
check("every way out says why in the log", (install.match(/vp_log\(/g) ?? []).length >= 7, true);

const child = fn("user_panels_child");
check("Discord's own call always runs, after the slot and before the right-click layer",
    /\n    \}\n    void\* r = g_cards_child\(out, host, card\);\n    panel_context\(out\);\n    return r;\n\}$/.test(child), true);
check("the layer's click id is the one cinder/ui.js listens for",
    [...inject.slice(inject.indexOf("const Site kSites[] = {")).matchAll(/^    \{"(\w+)"/gm)].findIndex(m => m[1] === "account_panel") + 0x7fff0000,
    Number(fs.readFileSync(path.join(R, "js/cinder/ui.js"), "utf8").match(/"account-panel": (0x[0-9a-f]+)/)[1]));
check("nothing added unless the slot is filled or the probe is on", /if \(\(n \|\| probe\) && !panel_cards_guarded\(host, n, probe\)\) \{/.test(child), true);
check("off while plugin elements are off", /if \(!g_failed && native_page_ready\(\)\) \{/.test(child), true);
check("the probe: plugins.Cinder.userPanelProbe, off by default",
    /cinder_setting_bool\("Cinder", "userPanelProbe", false\)/.test(fn("panel_probe")), true);
check("the probe card: 60 px, full width, tinted",
    /kPanelProbe = \{\{"st", \{\{"h", 60\}, \{"fullWidth", 1\}, \{"bg", 0xff00ff59u\}/.test(inject), true);
check("the slot is built under SEH", /SEH_TRY \{[\s\S]*native_tree_build\(\*node, any, &add_press\)[\s\S]*SEH_EXCEPT/.test(fn("panel_cards_guarded")), true);

done();
