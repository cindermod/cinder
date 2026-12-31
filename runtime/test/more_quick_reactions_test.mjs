// Node test: MoreQuickReactions. The work is native (plugins/moreQuickReactions/native.cpp), so this checks that the
// definition is Vencord's and that the native side uses the same names, limits and symbols; the finder has its own test
// (patcher/tests/test_quick_reactions.py).
// Run: node runtime/test/more_quick_reactions_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/moreQuickReactions/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["MoreQuickReactions", "Increases the number of reactions available in the Quick React hover menu", ["iamme"],
        ["Emotes", "Reactions", "Customisation", "Shortcuts"]]);
const { description, default: count, min, max } = Plugin.settings.def.reactionCount;
check("Vencord's setting", [Object.keys(Plugin.settings.def), description, count, min, max],
    [["reactionCount"], "Number of reactions (0-42)", 5, 0, 42]);

const native = fs.readFileSync(path.join(R, "plugins/moreQuickReactions/native.cpp"), "utf8");
check("native side: same name, setting, default and limit",
    [/static NativePatch reg\{"MoreQuickReactions", start, true\}/, /cinder_plugin_enabled\("MoreQuickReactions", false\)/,
        /cinder_setting\("MoreQuickReactions", "reactionCount"\)/, /: 5\.0;/, /kPhoenix = 3, kMax = 42;/].map(re => re.test(native)),
    [true, true, true, true, true]);
check("only the bar's list changes", /t_bar = CALLER\(\) == g_ret && /.test(native) && /if \(t_bar && iter\)/.test(native), true);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
for (const sym of ["quick_reactions_list", "quick_reactions_take", "quick_reactions_ret"])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), decls.includes(`("${sym}", "w", "")`)], [true, true]);

done();
