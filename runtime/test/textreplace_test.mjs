// Node test: TextReplace through the real cinder.js, with the native side faked: Vencord's rule
// engine, the migration from Cinder's old text rules, a Vencord settings import (the real
// core/import_vencord.cpp, built with c++ if there is one) and the rule editor, driven through
// cinder/ui as the settings page drives it. Run: node runtime/test/textreplace_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeNative } from "./harness.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-textreplace-"));
const entry = path.join(tmp, "entry.js");
const pluginFile = path.join(R, "plugins/textReplace/index.tsx");
fs.writeFileSync(entry, [
    ...["cinder/url", "cinder/stores", "cinder/ui", "@api/MessageEvents", "@api/MessageAccessories", "@api/ChatButtons"].map(m => `import "${m}";`),
    `export { default as Plugin, applyRules, migrateRules } from ${JSON.stringify(pluginFile)};`,
    `export { renderAll } from "cinder/ui";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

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

const stored = new Map();
const uiSlots = new Map();
let now = 1000;
globalThis.__native = fakeNative({
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
}, { allowErrors: /Invalid regex: (\[|\/a\(\/)$/ });   // the bad patterns the test enters
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, applyRules, migrateRules, renderAll } = await import(pathToFileURL(bundle).href);
const get = k => { const v = stored.get(`TextReplace.${k}`); return v === undefined ? undefined : JSON.parse(v); };
const put = (k, v) => stored.set(`TextReplace.${k}`, JSON.stringify(v));

// JSON with object keys sorted (core's JSON library sorts them)
const canon = v => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = canon(got) === canon(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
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

// ---- 3. a Vencord settings import (core/import_vencord.cpp) --------------------------------------
const described = JSON.parse(C.describe()).find(p => p.name === "TextReplace");
check("describe: rule arrays are CUSTOM (7), so import copies them", described.options.filter(o => o.key.endsWith("Rules")).map(o => o.type), [7, 7]);
const cxx = process.env.CXX || "c++";
let haveCxx = true;
try { execFileSync(cxx, ["--version"], { stdio: "ignore" }); } catch { haveCxx = false; }
if (!haveCxx) process.stdout.write("SKIP import: no C++ compiler (set CXX)\n");
else {
    // core/import_vencord.cpp with the plugin list core/js.cpp makes from describe() (its switch)
    // and settings in a JSON object; prints the settings it set.
    const harness = path.join(tmp, "import_harness.cpp");
    fs.writeFileSync(harness, `
#include <cstdarg>
#include <cstdio>
#include <fstream>
#include <sstream>
#include <deque>
#include "core/plugins.h"
#include "core/settings.h"
using json = nlohmann::json;
static json g_set = json::object();
static std::vector<PluginDef> g_plugins;
static std::deque<std::string> g_keep;
static const char* keep(const std::string& s) { g_keep.push_back(s); return g_keep.back().c_str(); }
void vp_log(const char*, ...) {}
bool cinder_setting_set(const char* plugin, const char* key, const json& value) { g_set[plugin][key] = value; return true; }
const std::vector<PluginDef>& cinder_plugins() { return g_plugins; }
int cinder_import_vencord(const std::string& text);
static std::string slurp(const char* p) { std::ifstream f(p); std::stringstream s; s << f.rdbuf(); return s.str(); }
int main(int, char** argv) {
    for (const json& p : json::parse(slurp(argv[1]))) {
        PluginDef d{};
        d.name = keep(p.value("name", "?"));
        for (const json& o : p["options"]) {
            OptionType ot;
            switch (o.value("type", -1)) {
                case 0: ot = OptionType::String; break;
                case 1: case 5: ot = OptionType::Number; break;
                case 3: ot = OptionType::Boolean; break;
                case 4: ot = OptionType::Select; break;
                default: continue;
            }
            d.options.push_back({keep(o.value("key", "")), ot, "", json()});
        }
        g_plugins.push_back(std::move(d));
    }
    int n = cinder_import_vencord(slurp(argv[2]));
    printf("%d\\n%s\\n", n, g_set.dump().c_str());
}
`);
    const exe = path.join(tmp, "import_harness");
    execFileSync(cxx, ["-std=c++20", "-O0", "-w", "-I.", "-Ithird_party/json", "-Iplatform/linux/include", harness, "core/import_vencord.cpp", "-o", exe], { cwd: R, stdio: ["ignore", "ignore", "inherit"] });
    fs.writeFileSync(path.join(tmp, "plugins.json"), JSON.stringify([described]));
    const backup = { settings: { plugins: { TextReplace: { enabled: true, stringRules: vStr, regexRules: vRe } } } };
    fs.writeFileSync(path.join(tmp, "backup.json"), JSON.stringify(backup));
    const [count, set] = execFileSync(exe, [path.join(tmp, "plugins.json"), path.join(tmp, "backup.json")], { encoding: "utf8" }).trim().split("\n");
    const imported = JSON.parse(set).TextReplace;
    check("import: plugin imported", count, "1");
    check("import: rules kept as Vencord's arrays", [imported?.stringRules, imported?.regexRules], [vStr, vRe]);
    stored.clear();
    for (const [k, v] of Object.entries(imported)) put(k, v);
    migrateRules();
    check("import: migration leaves them alone", [get("stringRules"), get("regexRules")], [vStr, vRe]);
    check("import: rules apply as in Vencord", cases.map(s => applyRules(s)), cases.map(s => vencordApply(s, vStr, vRe)));
}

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

// ---- timing --------------------------------------------------------------------------------------
put("stringRules", vStr);
put("regexRules", vRe);
const t0 = process.hrtime.bigint();
for (let i = 0; i < 20000; i++) applyRules("running late brb, u ok? apple");
process.stdout.write(`applyRules with 8 rules: ${(Number(process.hrtime.bigint() - t0) / 20000 / 1000).toFixed(1)} µs per message (node)\n`);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
