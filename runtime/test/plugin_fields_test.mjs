// Node test: a plugin's fields that Cinder doesn't know, but nearly (js/cinder.js fieldProblems), and Vencord's that do
// nothing here: said once in the log, and nothing about a plugin's own fields. Every plugin that comes with Cinder is
// clean. Run: node runtime/test/plugin_fields_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const logs = [];
const C = bootCinder({ now: () => 1000, pluginEnabled: () => false, log: (l, t) => logs.push([l, t]) }, { allowErrors: true });
const told = () => logs.splice(0).filter(([l]) => l === "warn").map(([, t]) => t);
const dirs = fs.readdirSync(path.join(R, "plugins")).filter(d => ["index.ts", "index.tsx"].some(f => fs.existsSync(path.join(R, "plugins", d, f))));
await bundle(dirs.map(d => `plugins/${d}`), { imports: BOOT_IMPORTS });
ok("the plugins are there", C.plugins.length > 120);
check("no plugin of Cinder's has a misspelt field", C.plugins.flatMap(p => C.fieldProblems(p).filter(x => x.code === "unknown-field").map(x => `${p.name}: ${x.message}`)), []);
check("and nothing is said about them", told().filter(t => /Cinder doesn't/.test(t)), []);

C.beginUser();
await bundle({ ts: `
    import definePlugin, { OptionType } from "@utils/types";
    import { definePluginSettings } from "@api/Settings";
    const p = (name, o) => definePlugin({ name, description: "d", authors: [], ...o });
    p("Typo", { onMesageClick() { }, start() { } });
    p("Capitals", { onKeydown() { }, start() { } });
    p("Option", { start() { }, settings: definePluginSettings({ loud: { type: OptionType.BOOLEAN, description: "d", defualt: true, onChnage() { } } }) });
    p("Own", { start() { }, helper() { }, state: 1, onGuild() { }, messages: [], startTime: 3, stops: undefined, stop() { }, userColors: {}, userColor() { } });
    p("Ported", { patches: [{ find: "x", replacement: {} }], managedStyle: "x", start() { this.ran = true; } });
    p("Useless", { patches: [{ find: "x", replacement: {} }], toolboxActions: {} });
    p("Empty", { patches: [], start() { } });
    p("Menu", { patches: [{ find: "x" }], contextMenus: { "no-such-menu"() { } } });
` });
check("said once, in words that say what to do", told(), [
    "plugin Typo: Cinder doesn't know onMesageClick. Did you mean onMessageClick?",
    "plugin Capitals: Cinder doesn't know onKeydown. Did you mean onKeyDown?",
    "plugin Option: Cinder doesn't know settings.loud.defualt. Did you mean default?",
    "plugin Option: Cinder doesn't know settings.loud.onChnage. Did you mean onChange?",
    "plugin Ported: Cinder doesn't use patches (Phoenix has no webpack modules to change; use Cinder's hooks), managedStyle (Phoenix has no CSS; use themes).",
    "plugin Useless: Cinder doesn't use patches (Phoenix has no webpack modules to change; use Cinder's hooks), toolboxActions.",
    "plugin Menu: Cinder doesn't use patches (Phoenix has no webpack modules to change; use Cinder's hooks).",
]);
C.sync(); C.sync();
check("not again when they start", told().filter(t => /Cinder doesn't/.test(t)), []);
const notes = Object.fromEntries(JSON.parse(C.describe()).map(p => [p.name, p.notes ?? []]));
check("a plugin with nothing else says so on its page, and only that one", Object.keys(notes).filter(n => notes[n].some(l => /Does nothing on Cinder/.test(l))), ["Useless"]);
check("in these words", notes.Useless, ["Does nothing on Cinder: it only has parts for Vencord (patches, toolboxActions)"]);
done();
