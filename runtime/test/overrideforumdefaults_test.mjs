// Node test: OverrideForumDefaults. The work is native (plugins/overrideForumDefaults/native.cpp
// answers Phoenix's forum default getters); this checks the plugin's settings are Vencord's and
// that native.cpp reads the same keys, values and defaults. The native side itself (when it starts,
// its hooks, what the getters answer) runs in test/overrideforumdefaults_native_test.cpp
// (sh test/overrideforumdefaults_native_test.sh).
// Run: node runtime/test/overrideforumdefaults_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const C = bootCinder({ pluginEnabled: () => true, dataLoad: () => "{}", dataSave: () => {} });
const [{ default: Plugin }] = await bundle(["plugins/overrideForumDefaults/index.ts"]);
C.sync();

const def = Plugin.settings.def;
const opts = key => def[key].options.map(o => [o.label, o.value, !!o.default]);
check("named as Vencord's", Plugin.name, "OverrideForumDefaults");
check("layout: Vencord's options, List by default", opts("defaultLayout"), [["List", 1, true], ["Gallery", 2, false]]);
check("sort: Vencord's options, Recently Active by default", opts("defaultSortOrder"), [["Recently Active", 0, true], ["Date Posted", 1, false]]);
check("defaults read through the store", [Plugin.getLayout(), Plugin.getSortOrder()], [1, 0]);

// native.cpp answers Phoenix with these: the same keys, the same values (Phoenix's layout 1 list /
// 2 gallery, sort 0 recently active / 1 date posted, as web's), the same defaults when unset.
const native = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../plugins/overrideForumDefaults/native.cpp"), "utf8");
ok("native reads defaultLayout, default 1, gallery only on 2", /whole\(cinder_setting\(kPlugin, "defaultLayout"\), 1\)/.test(native) && /layout == 2 \? 2 : 1/.test(native));
ok("native reads defaultSortOrder, default 0, date posted only on 1", /whole\(cinder_setting\(kPlugin, "defaultSortOrder"\), 0\)/.test(native) && /sort == 1 \? 1 : 0/.test(native));
ok("native checks the plugin under its name", /kPlugin = "OverrideForumDefaults"/.test(native) && /NativePatch reg\{"OverrideForumDefaults"/.test(native));
ok("off: Phoenix's own getters answer", /if \(!enabled\(\)\) return g_layout_orig\(/.test(native) && /if \(!enabled\(\)\) return g_sort_orig\(/.test(native));
ok("the symbols native.cpp asks for are the patcher's", /cinder_symbol_opt\("forum_default_layout"\)/.test(native) && /cinder_symbol_opt\("forum_default_sort"\)/.test(native));

done();
