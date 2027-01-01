// Node test: the "accountpanel-above" slot on 2.0.101989, where the account panel is a frame region
// and no site. The work is native (ui/ui_inject.cpp user_panels_child: the slot goes into the panel's
// card column "user-panels-host" ahead of Discord's first card), so this checks the source: the call
// is redirected only where the account_panel site is gone and only after it is checked, nothing is
// added while the slot is empty, and the probe card stays off unless settings.json turns it on.
// patcher/tests/test_build_scans.py checks the finder (user_panels_child_call) on each build.
// Run: node runtime/test/userpanels_test.mjs
import fs from "node:fs";
import path from "node:path";
import { R, check, done } from "./harness.mjs";

const inject = fs.readFileSync(path.join(R, "ui/ui_inject.cpp"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
const fn = name => inject.replace(/\r\n/g, "\n").match(new RegExp(`\\n[^\\n]*\\b${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";

check("declared for the patcher, Windows only and optional", decls.includes(`("user_panels_child_call", "w", "")`), true);
check("installed only where the account_panel site is not hooked",
    [/if \(g_account_hooked\)\s+vp_log\([^;]*\);\s+else if \(!native_page_ready\(\)\)\s+vp_log\([^;]*\);\s+else\s+g_account_cards = user_panels_install\(exe\);/.test(inject), /if \(st == MH_OK && strcmp\(s\.name, "account_panel"\) == 0\) \{\s+g_account_hooked = true;/.test(inject)].every(Boolean), true);
const install = fn("user_panels_install");
check("the call is checked to be `call rel32` to ui_child_any before it is changed",
    /if \(at\[0\] != 0xe8 \|\| at \+ 5 \+ \*\(const int32_t\*\)\(at \+ 1\) != child\) \{/.test(install), true);
check("the original is set before the call is redirected",
    install.indexOf("g_cards_child = (CardChildFn)child;") > 0 &&
    install.indexOf("g_cards_child = (CardChildFn)child;") < install.indexOf("redirect_call(at, (void*)&user_panels_child,"), true);
const redirect = fn("redirect_call");
check("the thunk must be within rel32 reach", /if \(rel != \(int32_t\)rel\) \{/.test(redirect), true);
check("every way out says why in the log", [install, redirect].map(f => (f.match(/return false;/g) ?? []).length === (f.match(/vp_log\([^;]*;\s+return false;/g) ?? []).length), [true, true]);

// The place above the member list (memberlist-above) takes the same way.
const list = fn("member_list_install"), above = fn("member_list_child");
check("the member list's call is checked, and its original set, before it is redirected",
    [/if \(at\[0\] != 0xe8 \|\| at \+ 5 \+ \*\(const int32_t\*\)\(at \+ 1\) != child\) \{/, /g_list_child = \(ListChildFn\)child;/, /redirect_call\(at, \(void\*\)&member_list_child,/].map(r => list.search(r)).every((n, i, all) => n > (all[i - 1] ?? 0)), true);
check("Discord's own list always goes in, after the slot", /\n    \}\n    return g_list_child\(out, panel, list\);\n\}$/.test(above), true);
check("nothing is added above the list while the slot is empty or plugin elements are off",
    /if \(!g_failed && native_page_ready\(\)\) \{/.test(above) && /if \(node && node->is_object\(\) && !panel_cards_guarded\(/.test(above), true);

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
