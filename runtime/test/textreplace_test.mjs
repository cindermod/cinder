// Node test: TextReplace through the real cinder.js, with the native side faked: Vencord's rule
// engine, the migration from Cinder's old text rules, a Vencord settings import and the rule
// editor, driven through cinder/ui as the settings page drives it.
// Run: node runtime/test/textreplace_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check as checkBy, done } from "./harness.mjs";

// Vencord's own applyRules (src/plugins/textReplace), to compare with.
function vencordApply(content, stringRules, regexRules) {
    function stringToRegex(str) {
        const match = str.match(/^(\/)?(.+?)(?:\/([gimsuyv]*))?$/);
        return match ? new RegExp(match[2], match[3]?.split("").filter((c, i, a) => a.indexOf(c) === i).join("") ?? "g") : new RegExp(str);
    }
    if (content.length === 0) return content;
    for (const rule of stringRules) {
        if (!rule.find) continue;
        if (rule.onlyIfIncludes && !content.includes(rule.onlyIfIncludes)) continue;
        content = ` ${content} `.replaceAll(rule.find, rule.replace.replaceAll("\\n", "\n")).replace(/^\s|\s$/g, "");
    }
    for (const rule of regexRules) {
        if (!rule.find) continue;
        if (rule.onlyIfIncludes && !content.includes(rule.onlyIfIncludes)) continue;
        try { content = content.replace(stringToRegex(rule.find), rule.replace.replaceAll("\\n", "\n")); } catch { }
    }
    return content.trim();
}

const writes = [];
const stored = new Map();
const uiSlots = new Map();
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { if (p === "TextReplace") writes.push(k); return stored.set(`${p}.${k}`, v); },
    uiSet: (slot, json) => uiSlots.set(slot, json), settingsBackup: id => { queueMicrotask(() => C.settingsDone(id, "copy.json")); return true; }, settingsFlush: id => { queueMicrotask(() => C.settingsDone(id, "1")); return true; },
}, { allowErrors: /Invalid regex in a rule$/ });   // the bad patterns the test enters
const [{ default: Plugin, applyRules, migrateRules }, { renderAll }, { planImport, applyImport }] = await bundle(["plugins/textReplace/index.tsx", "cinder/ui", "cinder/vencordImport"],
    { imports: ["cinder/url", "cinder/stores", "cinder/ui", "@api/MessageEvents", "@api/MessageAccessories", "@api/ChatButtons"] });
const get = k => { const v = stored.get(`TextReplace.${k}`); return v === undefined ? undefined : JSON.parse(v); };
const put = (k, v) => stored.set(`TextReplace.${k}`, JSON.stringify(v));

// JSON with object keys sorted (core's JSON library sorts them)
const canon = v => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
const check = (name, got, want) => checkBy(name, got, want, canon);
const send = (content, channel = "123") => {
    const r = C.http("req:POST /channels/:id/messages", `/channels/${channel}/messages`, 0, JSON.stringify({ content }));
    return r ? JSON.parse(r).content : content;
};
const strip = rules => rules.map(({ id, ...r }) => r);

// ---- 1. migration from the old text format ------------------------------------------------------
const oldString = "brb => be right back\nomw => on my way if: !\nidk => i don't know ;; ty => thank you\nnot a rule\n => x";
const oldRegex = "/(\\d+)c/g => $1°C\n/hi/i => hello\\nthere if: please";
put("stringRules", oldString);
put("regexRules", oldRegex);
// What the old version sent, worked out with the old text rules read as Vencord's
const oldParse = text => text.split(/\n| ;; /).map(l => l.trim()).filter(l => l && l.includes(" => ")).map(l => {
    const a = l.indexOf(" => "); let replace = l.slice(a + 4), only = "";
    const c = replace.lastIndexOf(" if: "); if (c >= 0) { only = replace.slice(c + 5); replace = replace.slice(0, c); }
    return { find: l.slice(0, a), replace, onlyIfIncludes: only };
});
const samples = ["brb", "omw!", "omw", "idk ty", "it is 20c and 5c", "HI please", "hi", "", "  brb  ", "a brb b"];
const before = samples.map(s => vencordApply(s, oldParse(oldString), oldParse(oldRegex)));

C.sync();   // start() migrates
check("migrate: string rules", strip(get("stringRules")), [
    { name: "", find: "brb", replace: "be right back", onlyIfIncludes: "" },
    { name: "", find: "omw", replace: "on my way", onlyIfIncludes: "!" },
    { name: "", find: "idk", replace: "i don't know", onlyIfIncludes: "" },
    { name: "", find: "ty", replace: "thank you", onlyIfIncludes: "" },
]);
check("migrate: regex rules", strip(get("regexRules")), [
    { name: "", find: "/(\\d+)c/g", replace: "$1°C", onlyIfIncludes: "" },
    { name: "", find: "/hi/i", replace: "hello\\nthere", onlyIfIncludes: "please" },
]);
check("migrate: rules get ids", get("stringRules").every(r => /^[0-9a-f-]{36}$/.test(r.id)) && new Set(get("stringRules").map(r => r.id)).size === 4, true);
check("migrate: old text kept", [get("stringRulesText"), get("regexRulesText")], [oldString, oldRegex]);
const afterOnce = stored.get("TextReplace.stringRules");
migrateRules();
Plugin.stop?.(); Plugin.start();
check("migrate: twice changes nothing", stored.get("TextReplace.stringRules"), afterOnce);
check("migrate: applyRules output unchanged", samples.map(s => applyRules(s)), before);
check("migrate: sent messages unchanged", samples.filter(Boolean).map(s => send(s)), before.filter((_, i) => samples[i]));
check("rules channel left alone", send("brb", "1102784112584040479"), "brb");

// An old empty setting, or none: Vencord's default (one empty rule)
stored.clear();
put("stringRules", "");
migrateRules();
check("migrate: empty text gives one empty rule", strip(get("stringRules")), [{ name: "", find: "", replace: "", onlyIfIncludes: "" }]);
check("migrate: empty text not kept", get("stringRulesText"), undefined);
check("no setting: nothing stored", get("regexRules"), undefined);
check("no setting: nothing changes", applyRules("brb"), "brb");

// ---- 2. Vencord's engine on Vencord's arrays ------------------------------------------------------
stored.clear();
const vStr = [
    { name: "", find: "brb", replace: "be right back", onlyIfIncludes: "", id: "a" },
    { name: "x", find: "u", replace: "you", onlyIfIncludes: "?", id: "b" },
    { name: "", find: "", replace: "never", onlyIfIncludes: "", id: "c" },
    { name: "", find: "nl", replace: "line\\nbreak", onlyIfIncludes: "", id: "d" },
];
const vRe = [
    { name: "", find: "/(\\w+)ing\\b/g", replace: "$1in'", onlyIfIncludes: "", id: "e" },
    { name: "", find: "[", replace: "bad regex", onlyIfIncludes: "", id: "f" },
    { name: "", find: "/^a/gi", replace: "A", onlyIfIncludes: "", id: "g" },
    { name: "", find: "plain", replace: "PLAIN", onlyIfIncludes: "", id: "h" },
];
put("stringRules", vStr);
put("regexRules", vRe);
const cases = ["brb", "u ok?", "u ok", "nl", "running and jumping", "apple plain plain", " brb ", "xbrbx", "a", ""];
check("engine: same output as Vencord's", cases.map(s => applyRules(s)), cases.map(s => vencordApply(s, vStr, vRe)));

// ---- 3. a Vencord settings import (js/cinder/vencordImport.js) ------------------------------------
stored.clear();
const backup = { settings: { plugins: { TextReplace: { enabled: true, stringRules: vStr, regexRules: vRe } } } };
const plan = planImport(JSON.stringify(backup));
check("import: the rules are known", [plan.matched, plan.options.map(o => o.key), plan.unknownOptions], [1, ["stringRules", "regexRules"], []]);
check("import: done", (await applyImport(plan, false)).ok, true);
check("import: rules kept as Vencord's arrays", [get("stringRules"), get("regexRules")], [vStr, vRe]);
migrateRules();
check("import: migration leaves them alone", [get("stringRules"), get("regexRules")], [vStr, vRe]);
check("import: rules apply as in Vencord", cases.map(s => applyRules(s)), cases.map(s => vencordApply(s, vStr, vRe)));

// ---- 4. the editor (COMPONENT setting), as the settings page draws it ----------------------------
stored.clear();
const SLOT = "setting:TextReplace:replace";
const tick = () => { now += 300; C.tick?.(); renderAll(); };
const tree = () => JSON.parse(uiSlots.get(SLOT) || "null");
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
// The innermost clickable element whose text is `label`.
const click = label => {
    const hit = nodes(tree()).filter(x => x.click && text(x).replace(/[\u25B4\u25BE]$/, "").trim() === label)[0];
    if (!hit) throw new Error(`no "${label}" in ${nodes(tree()).filter(x => x.click).map(text).join(" | ")}`);
    C.uiClick(hit.click, 0); tick();
};
const inputs = () => nodes(tree()).filter(x => x.t === "input");
const type = (placeholder, value, nth = 0) => {
    const hit = inputs().filter(x => x.ph === placeholder)[nth];
    if (!hit) throw new Error(`no input "${placeholder}"`);
    C.uiInput(hit.id, value); tick();
};
const titles = () => nodes(tree()).filter(x => x.click).map(text).filter(s => /Rule/.test(s) && !/^(Add|Delete|Move)/.test(s.trim())).map(s => s.replace(/[▴▾]$/, "").trim());

C.settingsExpanded("TextReplace", true);
tick();
check("editor: drawn with both sections and the tester", ["Rule Tester", "Simple Replacements", "Regex Replacements"].every(s => text(tree()).includes(s)), true);
check("editor: one empty rule each", titles(), ["Empty Rule 1", "Empty Rule 1"]);
click("Empty Rule 1");
type("The text to replace", "brb");
type("The text to replace the found text with", "be right back");
check("editor: typing saves the rule", strip(get("stringRules")), [{ name: "", find: "brb", replace: "be right back", onlyIfIncludes: "" }]);
check("editor: title follows find", titles()[0], "Rule 1 - brb");
type("Type a message to test rules on", "ok brb");
check("editor: tester shows the result", text(tree()).includes("ok be right back"), true);
{
    const hint = inputs().find(x => x.ph?.includes("message") && /optional/i.test(x.ph)).ph;
    check("editor: short hint for the optional condition", hint, "Text the message must contain (optional)");
    type(hint, "ok");
    type("Type a message to test rules on", "brb brb");
    check("editor: both words stay until the condition matches", text(tree()).includes("brb brb"), true);
    type("Type a message to test rules on", "ok brb brb");
    check("editor: replace every match when the condition is met", text(tree()).includes("ok be right back be right back"), true);
    type(hint, "");
    type("Type a message to test rules on", "ok brb");
}
{   // the result is drawn in the normal text colour (Vencord's TextInput), the empty box in muted
    const colorOf = s => nodes(tree()).find(x => x.st?.bg && text(x) === s)?.st?.color;
    const result = colorOf("ok be right back");
    type("Type a message to test rules on", "");
    const empty = colorOf("Message with rules applied");
    check("editor: tester result in the text colour, empty box muted", [result, empty], [C.parseColor("#dbdee1"), C.parseColor("#949ba4")]);
    type("Type a message to test rules on", "ok brb");
}
click("Add Rule");
check("editor: add rule", titles().slice(0, 2), ["Rule 1 - brb", "Empty Rule 2"]);
const clickable = label => nodes(tree()).some(x => x.click && text(x).trim() === label);
check("editor: add is off while the last rule is empty", clickable("Add Rule"), false);
click("Empty Rule 2");
type("The text to replace", "ok", 1);
type("An optional name to help you identify this rule.", "okay rule", 1);
check("editor: second rule saved", strip(get("stringRules"))[1], { name: "okay rule", find: "ok", replace: "", onlyIfIncludes: "" });
click("Move Up");
check("editor: move up", get("stringRules").map(r => r.find), ["ok", "brb"]);
type("Search for a rule...", "brb", 0);
check("editor: search", titles().slice(0, 1), ["Rule 2 - brb"]);
check("editor: no moving while searching", clickable("Move Up") || clickable("Move Down"), false);
click("Delete Rule");   // the one rule shown: brb
type("Search for a rule...", "", 0);
check("editor: delete rule", get("stringRules").map(r => r.find), ["ok"]);
check("editor: open rule stays open", inputs().filter(x => x.ph === "The text to replace").map(x => x.v), ["ok"]);
click("Empty Rule 1");
type("The regex pattern", "/a(/");
check("editor: bad regex shows the error", /SyntaxError|Invalid|unterminated/i.test(text(tree())), true);
check("editor: bad regex does not break sending", send("ok brb"), "brb");
C.settingsExpanded("TextReplace", false);

// ---- 5. older arrays can arrive while the editor is open ------------------------------------------
stored.clear();
put("stringRules", vStr);
put("regexRules", vRe);
C.settingsExpanded("TextReplace", true);
tick();
const previousRules = [
    { find: "alpha", replace: "one", extra: "kept" },
    { find: "beta", replace: "two", id: "shared" },
    { find: "again", replace: "twice", id: "shared" },
    { find: "delta", replace: "four", id: "   " },
];
const previousRegex = [
    { find: "gamma", replace: "three" },
    { find: "/last/g", replace: "end", id: "shared" },
    { find: "kept", replace: "ok", id: "unchanged" },
];
const oldPlan = planImport(JSON.stringify({ settings: { plugins: {
    TextReplace: { enabled: true, stringRules: previousRules, regexRules: previousRegex },
} } }));
check("live import: done", (await applyImport(oldPlan, false)).ok, true);
tick();
const ids = () => [...get("stringRules"), ...get("regexRules")].map(r => r.id);
const repairedIds = ids();
check("live import: distinct nonempty ids in both lists", new Set(repairedIds.filter(id => typeof id === "string" && id.trim())).size, 7);
check("live import: keep the first and all other valid ids", [repairedIds[1], repairedIds[6]], ["shared", "unchanged"]);
check("live import: preserve rule data and order", [strip(get("stringRules")), strip(get("regexRules"))], [strip(previousRules), strip(previousRegex)]);
click("Rule 1 - alpha");
const editInputs = () => inputs().filter(x => x.ph === "The text to replace" || x.ph === "The regex pattern");
check("live import: only the chosen rule opens", editInputs().map(x => x.v), ["alpha"]);
type("The text to replace", "first");
check("live import: typing changes the chosen rule only", [get("stringRules").map(r => r.find), get("regexRules").map(r => r.find)],
    [["first", "beta", "again", "delta"], ["gamma", "/last/g", "kept"]]);
check("live import: test the edited rules", applyRules("first beta gamma"), "one two three");
type("Search for a rule...", "one");
check("live import: search with no names or conditions", titles()[0], "Rule 1 - first");
type("Search for a rule...", "");
writes.length = 0;
tick(); Plugin.start(); tick();
check("live import: no writes on redraw or restart", [writes, ids()], [[], repairedIds]);
C.settingsExpanded("TextReplace", false);

// Starting directly with old arrays repairs only the list that needs it.
put("stringRules", previousRules);
put("regexRules", vRe);
writes.length = 0;
Plugin.start();
check("start: one write to the affected list", writes, ["stringRules"]);
check("start: never change the other array", get("regexRules"), vRe);
check("start: rule ids persist", ids().filter(Boolean).length, 8);
writes.length = 0;
Plugin.start();
check("start: no redundant writes", writes, []);

// A broken entry must neither eat its neighbours nor stop later, valid rules from applying.
const malformed = [null, 7, {}, { find: "first" }, { find: 3, replace: "bad" }, { find: "one", replace: null }];
const mixed = [...malformed, { find: "one", replace: "two", id: "only" }];
put("stringRules", mixed);
put("regexRules", [{ find: "[", replace: "invalid", id: "wrong" }, { find: "/(two)/g", replace: "[$1]", id: "right" }]);
writes.length = 0;
Plugin.start();
let result;
try { result = applyRules("one one"); } catch { result = "threw"; }
check("invalid entries and a bad pattern do not block later matches", result, "[two] [two]");
C.settingsExpanded("TextReplace", true);
tick();
check("editor: unreadable entries leave valid ones visible", titles().includes("Rule 7 - one"), true);
check("editor: no rewrite or removal of unreadable entries", [get("stringRules"), writes], [mixed, []]);
C.settingsExpanded("TextReplace", false);
put("stringRules", []);
put("regexRules", [{ find: "/(?=b)/g", replace: "!", id: "zero" }]);
check("regex: zero-width matches", applyRules("abb"), "a!b!b");
put("regexRules", [{ find: "/(ab)(c)/g", replace: "$$:$2:$1:$&", id: "groups" }]);
check("regex: dollar, captures and whole match", applyRules("abc"), "$:c:ab:abc");

// Clicks in flight can arrive on either side of a redraw.
let group = 0;
const startRows = () => {
    C.settingsExpanded("TextReplace", false);
    tick();
    group++;
    put("stringRules", ["one", "two", "three"].map(find => ({ id: "list" + group + find, find, replace: "x" })));
    put("regexRules", []);
    C.settingsExpanded("TextReplace", true);
    tick();
    ["one", "two", "three"].forEach((name, i) => click("Rule " + (i + 1) + " - " + name));
};
const rows = () => get("stringRules").map(r => r.find);
const buttons = label => nodes(tree()).filter(x => x.click && text(x).trim() === label).map(x => x.click);
// Time between clicks that are not a double click.
const clock = Date.now;
let ahead = 0;
Date.now = () => clock() + ahead;
const pause = () => { ahead += 1000; };
for (const redraw of [false, true]) {
    pause();
    startRows();
    const [remove] = buttons("Delete Rule");
    C.uiClick(remove, 0);
    if (redraw) tick();
    C.uiClick(remove, 0);
    tick();
    check("one rule removed when clicking twice " + (redraw ? "across draws" : "before redraw"), rows(), ["two", "three"]);
}
pause();
startRows();
const [first, second] = buttons("Delete Rule");
C.uiClick(first, 0); C.uiClick(second, 0); tick();
check("two different deletes still count", rows(), ["three"]);
startRows();
const one = editInputs()[0].id, down = buttons("Move Down")[0];
C.uiClick(down, 0);
C.uiInput(one, "moving");
tick();
check("typing follows the moved rule before redraw", rows(), ["two", "moving", "three"]);
check("the moved input keeps its identity", editInputs()[1].id, one);
C.uiClick(down, 0); tick();
check("the old move cannot move the next rule", rows(), ["two", "moving", "three"]);
C.uiInput(one, "after"); tick();
check("typing also follows it after redraw", rows(), ["two", "after", "three"]);
startRows();
const moveBeforeSearch = buttons("Move Down")[0];
type("Search for a rule...", "one");
C.uiClick(moveBeforeSearch, 0); tick();
check("filtering never turns a move into a delete", rows(), ["one", "two", "three"]);
C.settingsExpanded("TextReplace", false);

// ---- timing --------------------------------------------------------------------------------------
put("stringRules", vStr);
put("regexRules", vRe);
const t0 = process.hrtime.bigint();
for (let i = 0; i < 20000; i++) applyRules("running late brb, u ok? apple");
process.stdout.write(`applyRules with 8 rules: ${(Number(process.hrtime.bigint() - t0) / 20000 / 1000).toFixed(1)} µs per message (node)\n`);

done();
