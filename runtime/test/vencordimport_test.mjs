// Node test: a Vencord settings export into Cinder (js/cinder/vencordImport.js), with made-up files.
// Run: node runtime/test/vencordimport_test.mjs (needs tools/npm install).
import { readFileSync } from "node:fs";
import { setTimeout as later } from "node:timers";   // (the global one becomes Cinder's)
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const textOf = t => nodes(t).map(x => x.s ?? "").join("\n");

const stored = new Map(), slots = new Map(), sets = [], backups = [], notices = [], noticeIds = [], sent = [], imports = [];
let backupWorks = true, importWorks = true, setWorks = true, flushWorks = true, flushes = 0;
// The disk: the answer comes later, from another thread.
const answer = (id, what) => later(() => C.settingsDone(id, what), 1);
const C = bootCinder({
    now: () => 1000,
    settingGet: (p, k) => stored.get(`${p}.${k}`),
    settingSet: (p, k, v) => { sets.push([p, k, v]); stored.set(`${p}.${k}`, v); return setWorks; },
    settingsFlush: id => { flushes++; answer(id, flushWorks ? "1" : ""); return true; },
    pluginEnabled: (p, def) => stored.has(`${p}.enabled`) ? stored.get(`${p}.enabled`) === "true" : !!def,
    settingsBackup: id => { backups.push(new Map(stored)); answer(id, backupWorks ? "C:/made up/Cinder/before.json" : ""); return true; },
    settingsImport: (id, text) => {
        imports.push(text);
        if (importWorks) { stored.clear(); for (const [p, values] of Object.entries(JSON.parse(text).settings.plugins)) for (const [k, v] of Object.entries(values)) stored.set(`${p}.${k}`, JSON.stringify(v)); }
        answer(id, importWorks ? "1" : "");
        return true;
    },
    uiSet: (slot, json) => slots.set(slot, json),
    noticeShow: (id, message) => { noticeIds.push(id); notices.push(message); return true; },
    rest: (...a) => { sent.push(a); return true; }, fetch: (...a) => { sent.push(a); return true; },
});
const real = ["customRPC", "greetStickerPicker", "expressionManager", "fakeNitro", "shikiCodeblocks", "textReplace"].map(n => `plugins/${n}`);
const [{ planImport, planRestore }] = await bundle(["cinder/vencordImport", ...real, { ts: `
    import { definePluginSettings } from "@api/Settings";
    import definePlugin, { OptionType } from "@utils/types";
    const settings = definePluginSettings({
        flag: { type: OptionType.BOOLEAN, description: "d", default: false },
        size: { type: OptionType.NUMBER, description: "d", default: 5, isValid: v => v > 0 },
        name: { type: OptionType.STRING, description: "d", default: "" },
        apiKey: { type: OptionType.STRING, description: "d", default: "" },
        kagiSession: { type: OptionType.STRING, description: "d", default: "" },
        pinCookie: { type: OptionType.NUMBER, description: "d", default: 0 },
        address: { type: OptionType.STRING, description: "d", default: "" },
        mode: { type: OptionType.SELECT, description: "d", options: [{ label: "Slow", value: 1, default: true }, { label: "Fast", value: 2 }] },
        list: { type: OptionType.CUSTOM, default: [] },
    });
    export const Alpha = definePlugin({ name: "Alpha", description: "d", authors: [], settings });
    export const Beta = definePlugin({ name: "Beta", description: "d", authors: [], privacy: ["Asks example.com."], security: [{ text: "Changes what you send." }] });
    export const Gamma = definePlugin({ name: "Gamma", description: "d", authors: [] });
    export const Core = definePlugin({ name: "Core", description: "d", authors: [], required: true });
` }], { imports: BOOT_IMPORTS });
sets.length = 0;

const file = plugins => JSON.stringify({ settings: { plugins }, quickCss: "" });
const tree = () => JSON.parse(slots.get("import:vencord") || "null");
const page = () => textOf(tree());
const click = async label => {
    const b = nodes(tree()).filter(x => x.click && textOf(x).trim() === label).at(-1);
    ok("button: " + label, !!b);
    if (b) C.uiClick(b.click, 0);
    for (let i = 0; i < 100 && page().includes("Importing..."); i++) await new Promise(r => later(r, 1));
};

// ---- what isn't a Vencord export --------------------------------------------------------------------
check("not one: broken, a list, no plugins, Cinder's own backup",
    ["{", "[]", "{}", JSON.stringify({ settings: { plugins: [] } }), JSON.stringify({ cinder: 1, settings: { plugins: {} } })].map(planImport), [null, null, null, null, null]);

// ---- the plan ----------------------------------------------------------------------------------------
stored.set("Gamma.enabled", "true");
stored.set("Alpha.name", '"mine"');
const mixed = file({
    Alpha: { enabled: true, flag: true, size: 5, name: "theirs", apiKey: "sk-made-up-123", mode: 2, list: [1, 2], newer: { a: 1 }, nothing: null },
    Beta: { enabled: false },
    Gamma: { enabled: false },
    Core: { enabled: false },
    NotHere: { enabled: true, secretThing: 1 },
    NotHereOff: { enabled: false },
    Broken: 5,
});
const plan = planImport(mixed);
check("plugins to switch", [plan.on, plan.off], [["Alpha"], ["Gamma"]]);
check("options that differ, from and to", plan.options, [
    { plugin: "Alpha", key: "flag", from: false, to: true }, { plugin: "Alpha", key: "name", from: "mine", to: "theirs" },
    { plugin: "Alpha", key: "apiKey", from: "", to: "sk-made-up-123" }, { plugin: "Alpha", key: "mode", from: 1, to: 2 }, { plugin: "Alpha", key: "list", from: [], to: [1, 2] }]);
check("what Cinder doesn't have", [plan.unknownOn, plan.unknownOff, plan.unknownOptions], [["NotHere"], ["NotHereOff"], [{ plugin: "Alpha", key: "newer", why: "not in Cinder" }]]);
const bad = planImport(file({ Alpha: { flag: "yes", size: -1, mode: 9, list: "x", name: 4 } }));
check("values of the wrong kind, out of range or not a choice", [bad.options, bad.unknownOptions.map(o => o.key)], [[], ["flag", "size", "mode", "list", "name"]]);
check("names of JavaScript's own are only names", planImport(file({ constructor: { enabled: true }, Alpha: { toString: 1 } })),
    { matched: 1, on: [], off: [], options: [], unknownOn: ["constructor"], unknownOff: [], unknownOptions: [{ plugin: "Alpha", key: "toString", why: "not in Cinder" }], other: [] });
const own = planImport(file({
    CustomRPC: { profiles: [{ id: "a", label: "A" }], selectedProfileId: "a", appID: "1" },
    GreetStickerPicker: { multiGreetChoices: ["1"] }, ExpressionCloner: { enabled: true },
}));
check("a plugin's private settings are known", [own.options.map(o => o.key), own.unknownOptions], [["profiles", "selectedProfileId", "appID", "multiGreetChoices"], []]);
check("a plugin renamed since", own.on, ["ExpressionManager"]);
check("the file's other parts", planImport(JSON.stringify({ quickCss: "a{}", settings: { plugins: {}, themeLinks: ["x"], enabledThemes: [], cloud: { url: "x" } } })).other, ["QuickCSS", "themes", "cloud settings"]);
const shiki = values => file({ ShikiCodeblocks: values });
for (const [key, names] of [
    ["tryDiscordHighlighter", ["NEVER", "SECONDARY", "PRIMARY", "ALWAYS"]],
    ["useDevIcon", ["DISABLED", "GREYSCALE", "COLOR"]],
]) {
    for (const [i, name] of names.entries()) {
        const fromVencord = planImport(shiki({ [key]: name }));
        const fromCinder = planImport(shiki({ [key]: i }));
        check(`Shiki: ${name} maps to ${i}`, [fromVencord.options, fromVencord.unknownOptions], [fromCinder.options, []]);
    }
    for (const value of ["unknown", "0", names[0].toLowerCase(), [names[0]], names.length]) {
        const other = planImport(shiki({ [key]: value }));
        check(`Shiki: refuse an unknown ${key}`, [other.options, other.unknownOptions.map(o => o.key)], [[], [key]]);
    }
}
check("Shiki: leave other strings alone", planImport(shiki({ customTheme: "COLOR" })).options.map(o => o.to), ["COLOR"]);
check("looking changes nothing", [sets, backups.length], [[], 0]);

// ---- the page ------------------------------------------------------------------------------------------
C.previewVencordImport(mixed, "page");
ok("switches, options and the choice's name", ["Switch on (1)", "Alpha", "flag: off → on", 'name: "mine" → "theirs"', "mode: Slow → Fast", "list: a list of 0 → a list of 2"].every(t => page().includes(t)), page());
ok("a key isn't shown", !page().includes("sk-made-up") && page().includes("apiKey: nothing → (hidden)"), page());
ok("the plugins and options left out are listed", ["on in Vencord: NotHere", "off in Vencord: NotHereOff", "Options of Alpha: newer"].every(t => page().includes(t)), page());
check("showing changes nothing", [sets, backups.length, notices], [[], 0, []]);
await click("Cancel");
check("Cancel: gone, nothing changed", [tree(), sets], [null, []]);

C.previewVencordImport(mixed, "page");
backupWorks = false;
await click("Import these settings");
check("no copy of the old settings: nothing is imported", [sets, backups.length], [[], 1]);
ok("... and it says so", page().includes("nothing was imported"), page());
backupWorks = true;
const before = new Map(stored);
await click("Import these settings");
check("the copy is made before the first change", backups.at(-1), before, m => JSON.stringify([...m]));
check("only what was shown is set, options before the switch; Gamma stays on", sets, [
    ["Alpha", "flag", "true"], ["Alpha", "name", '"theirs"'], ["Alpha", "apiKey", '"sk-made-up-123"'], ["Alpha", "mode", "2"], ["Alpha", "list", "[1,2]"], ["Alpha", "enabled", "true"]]);
ok("the page names the copy and still lists what was left out", page().includes("C:/made up/Cinder/before.json") && page().includes("NotHere"), page());
await click("Close");
check("Close", tree(), null);
check("the settings file was written once", flushes, 1);

sets.length = 0;
C.previewVencordImport(mixed, "page");
ok("the same file again: nothing to import, only the switch off", page().includes("like that already"), page());
nodes(tree()).filter(x => x.click)[0] && C.uiClick(nodes(tree()).filter(x => x.click)[0].click, 0);
await click("Import these settings");
check("Also switch off, once it is chosen", sets, [["Gamma", "enabled", "false"]]);

sets.length = 0;
const copies = backups.length;
C.previewVencordImport(file({ Beta: { enabled: true } }), "page");
stored.set("Beta.enabled", "true");
await click("Import these settings");
check("settings changed while the page was open: nothing is imported unseen", [sets, backups.length - copies], [[], 0]);
ok("... the page has the new list and says so", page().includes("have changed since") && page().includes("like that already"), page());

sets.length = 0;
stored.delete("Beta.enabled");
C.previewVencordImport(file({ Beta: { enabled: true } }), "page");
const once = backups.length, button = nodes(tree()).filter(x => x.click && textOf(x).trim() === "Import these settings").at(-1);
C.uiClick(button.click, 0);
C.uiClick(button.click, 0);
ok("while the copy is written, the page says so and has no button", page().includes("Importing...") && !page().includes("Import these settings"), page());
stored.set("Beta.enabled", "true");
await new Promise(r => later(r, 30));
check("settings changed while the copy was written: one copy, nothing imported unseen", [backups.length - once, sets], [1, []]);
ok("... and it says so", page().includes("have changed since"), page());

// ---- what to know before it ----------------------------------------------------------------------------------
const rule = (find, replace, onlyIfIncludes = "") => ({ find, replace, onlyIfIncludes, id: find, name: "" });
stored.delete("Beta.enabled");
stored.set("TextReplace.stringRules", JSON.stringify([rule("old", "one")]));
C.previewVencordImport(file({ Beta: { enabled: true }, TextReplace: { stringRules: [rule("old", "one"), rule("brb", "be right back"), rule("a", `${" ".repeat(700)}b`)], regexRules: [rule("/x+/g", "L".repeat(500), "cat"), rule("", "")] } }), "page");
ok("new rules of TextReplace are shown, long ones cut", ['find "brb", replace with "be right back"', 'find "/x+/g", replace with "' + "L".repeat(300) + '...", only if the message has "cat"', 'find "a", replace with " ..."'].every(t => page().includes(t))
    && !page().includes('find "old"') && !page().includes('find ""'), page());
ok("and what a plugin that goes on says", page().includes("Beta: Changes what you send. Asks example.com."), page());
stored.set("Cinder.privacyNotes", "false");
C.previewVencordImport(file({ Beta: { enabled: true }, TextReplace: { stringRules: Array.from({ length: 52 }, (_, i) => rule(`w${i}`, "x")) } }), "page");
ok("without privacy notes: security only", page().includes("Beta: Changes what you send.") && !page().includes("example.com"), page());
ok("50 rules, then how many more", page().includes('find "w49"') && !page().includes('find "w50"') && page().includes("and 2 more rules"), page());
stored.delete("Cinder.privacyNotes"); stored.delete("TextReplace.stringRules");
await click("Cancel");

// ---- a backup of Cinder's own ------------------------------------------------------------------------------
const saved = new Map(stored), fresh = () => { stored.clear(); for (const [k, v] of [["Gamma.enabled", "true"], ["Alpha.name", '"mine"'], ["Alpha.size", "7"], ["Cinder.toasts", "true"]]) stored.set(k, v); };
const backup = (plugins, more = {}) => JSON.stringify({ cinder: 1, settings: { plugins }, ...more });
const mine = backup({ Alpha: { enabled: true, name: "theirs", apiKey: "sk-made-up-123" }, Gamma: {}, Core: { enabled: false }, NotHere: { enabled: true }, Cinder: { toasts: false } });
fresh(); sets.length = 0;
check("none of Cinder's: broken, another version, a plugin that isn't an object", ["{", "[]", backup([]), backup({ Alpha: 5 }), backup({}, { cinder: 2 }), file({})].map(planRestore), [null, null, null, null, null, null]);
const all = planRestore(mine);
check("what goes on and off, also by being absent", [all.on, all.off, all.unknownOn], [["Alpha"], ["Gamma"], ["NotHere"]]);
check("options of the file, and those that go back to their defaults", all.options.map(o => [o.key, o.from, o.to]), [["size", 7, 5], ["name", "mine", "theirs"], ["apiKey", "", "sk-made-up-123"]]);
const made = backups.length;
C.previewVencordImport(mine, "page");
ok("the page asks first", ["Nothing is changed yet", "replaces all", "Switch on (1)", "Switch off (1)", "Gamma", 'name: "mine" → "theirs"', "size: 7 → 5", "NotHere"].every(t => page().includes(t)) && !page().includes("sk-made-up"), page());
check("... and nothing is changed", [imports, sets, backups.length - made], [[], [], 0]);
await click("Cancel");
check("Cancel: gone, nothing changed", [tree(), imports, sets, backups.length - made], [null, [], [], 0]);
C.previewVencordImport(mine, "page");
backupWorks = false;
await click("Import these settings");
backupWorks = true;
check("no copy of the old settings: nothing is imported", [imports, page().includes("nothing was imported")], [[], true]);
importWorks = false;
await click("Import these settings");
importWorks = true;
ok("not imported: says so", page().includes("Could not import settings") && page().includes("Nothing was changed"), page());
await click("Close");
C.previewVencordImport(mine, "page");
stored.set("Gamma.enabled", "false"); imports.length = 0;
await click("Import these settings");
check("settings changed while the page was open: nothing is imported unseen", [imports, page().includes("have changed since"), page().includes("Switch off")], [[], true, false]);
const old = new Map(stored);
await click("Import these settings");
check("then the copy first, and the whole file", [[...backups.at(-1)], imports], [[...old], [mine]]);
ok("the page names the copy", page().includes("Settings imported") && !page().includes("Vencord settings imported") && page().includes("C:/made up/Cinder/before.json"), page());
await click("Close");
for (const [what, values, says] of [["Development mode", { developmentMode: true }, true], ["Native code", { nativeCode: false }, true], ["neither", { toasts: true }, false]]) {
    C.previewVencordImport(backup({ Cinder: values }), "page");
    check(`a file with ${what}: whether the page says that the two switches stay`, page().includes("stay as they are"), says);
}
C.previewVencordImport(backup({ Alpha: { ["made\nup".padEnd(200, "x")]: 1 } }), "page");
ok("a long name of an option is cut, on one line", page().includes(`made up${"x".repeat(53)}...: nothing → 1`), page());
C.previewVencordImport("\ufeff" + mine, "page");
ok("saved with Notepad", page().includes("replaces all"), page());
C.previewVencordImport(mine, "file");
C.noticeEvent(noticeIds.at(-1), "close");
ok("import-vencord.json is for Vencord's only", page().includes("not a Cinder or Vencord settings backup"), page());
for (const f of ["ui/native_page.cpp", "platform/mac/backup_mac.mm"])
    ok(`${f} only shows a file`, !/cinder_settings_import\(/.test(readFileSync(new URL(`../${f}`, import.meta.url), "utf8")));
stored.clear(); for (const [k, v] of saved) stored.set(k, v);

// ---- what the page must not show ------------------------------------------------------------------------
for (const [name, values, hidden, seen] of [
    ["a session", { kagiSession: "made-up-session" }, "made-up", "kagiSession: nothing → (hidden)"],
    ["a number", { pinCookie: 73501 }, "73501", "pinCookie: changed"],
    ["an address with a password", { address: "https://me:made-up@example.com" }, "made-up", '"https://example.com/..."'],
    ["an address with a key in it", { address: "https://example.com/hook/made-up?k=1" }, "made-up", '"https://example.com/..."'],
    ["only a server", { address: "https://example.com/" }, "...", '"https://example.com/"'],
]) {
    C.previewVencordImport(file({ Alpha: values }), "page");
    ok(`not shown: ${name}`, !page().includes(hidden) && page().includes(seen), page());
}

// ---- a file with very many or very long names ------------------------------------------------------------
const many = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Made${i}up`, { enabled: true }]));
C.previewVencordImport(file({ ...many(53), ["L".repeat(500)]: { enabled: false }, ["two\n\nlines"]: { enabled: false } }), "page");
ok("50 names, then how many more", page().includes("Made49up and 3 more") && !page().includes("Made50up"), page());
ok("a long name is cut, and a name is one line", page().includes(`${"L".repeat(60)}..., two lines`) && !page().includes("L".repeat(61)), page());
const emoji = "🙂".repeat(59);
C.previewVencordImport(file({ [emoji + "e\u0301!"]: { enabled: false }, ["a".repeat(60)]: { enabled: true } }), "page");
ok("a preview counts code points and keeps accents intact", page().includes(emoji + "...") && page().includes("a".repeat(60)), page());
C.previewVencordImport(file({ ["prefix" + " ".repeat(115) + "🙂tail"]: { enabled: true } }), "page");
ok("the preview's first cut also keeps whole characters", !page().includes("\ud83d") && page().includes("prefix"), page());
C.previewVencordImport(file(many(50)), "page");
ok("exactly 50: all of them", page().includes("Made49up") && !page().includes(" more"), page());
C.previewVencordImport(file({ Alpha: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`new${i}${"x".repeat(100)}`, 1])) }), "page");
ok("options too", page().includes("and 1 more option") && !page().includes("new50") && !page().includes("x".repeat(60)), page());

// ---- files that can't be shown ------------------------------------------------------------------------------
notices.length = 0;
C.previewVencordImport("", "page", "big");
ok("too large: says so", page().includes("That file is larger than 4 MB") && page().includes("Nothing was changed."), page());
check("... on the page only", notices, []);
for (const [why, words] of [["big", "larger than 4 MB"], ["unreadable", "could not be read"]]) {
    C.previewVencordImport("", "file", why);
    C.noticeEvent(noticeIds.at(-1), "close");
    ok(`at the start, ${why}: a note names the file`, notices.at(-1).includes("import-vencord.json in Cinder's folder") && notices.at(-1).includes(words), notices.at(-1));
}

// ---- settings that can't be saved ------------------------------------------------------------------------------
for (const [name, set, flush] of [["one was refused", false, true], ["the file could not be written", true, false]]) {
    stored.delete("Alpha.flag");
    C.previewVencordImport(file({ Alpha: { flag: true } }), "page");
    [setWorks, flushWorks] = [set, flush];
    await click("Import these settings");
    [setWorks, flushWorks] = [true, true];
    ok(`${name}: says so, and names the copy`, page().includes("Could not save imported settings") && page().includes("C:/made up/Cinder/before.json"), page());
    ok("... and not that it worked", !page().includes("Vencord settings imported") && !page().includes("Import these settings"), page());
    await click("Close");
}

// The names shown in the preview are the numeric settings saved by Cinder.
sets.length = 0;
const chosen = shiki({ tryDiscordHighlighter: "ALWAYS", useDevIcon: "COLOR" });
C.previewVencordImport(chosen, "page");
ok("Shiki: preview the chosen labels", page().includes(" → Always") && page().includes(" → Colored"), page());
check("Shiki: preview has not written anything", sets, []);
await click("Import these settings");
check("Shiki: save both numeric choices", sets, [["ShikiCodeblocks", "tryDiscordHighlighter", "3"], ["ShikiCodeblocks", "useDevIcon", "2"]]);
check("Shiki: the same export has no changes", planImport(chosen).options, []);
await click("Close");

ok("the page says that an export has the saved keys in it", /Settings Export contains:[\s\S]{0,900}keys that you saved for Translate and Last\.fm/.test(readFileSync(new URL("../ui/native_page.cpp", import.meta.url), "utf8")));

notices.length = 0;
C.previewVencordImport("not json", "page");
ok("another file: says it isn't a backup", page().includes("not a Cinder or Vencord settings backup"), page());
C.previewVencordImport(mixed, "file");
check("a file found at the start: a note, as nobody looks at the page", notices.length, 1);
ok("... that fits in one line of a small window, next to its button", notices[0].length <= 120, notices[0]);
ok("the page says where the file is after a restart", page().includes("choose import-vencord.read.json"), page());
C.previewVencordImport(mixed, "page");
ok("... not for a file you picked yourself", page().includes("What this file would change") && !page().includes("import-vencord.read.json"), page());
check("nothing was sent anywhere", sent, []);
done();
