// Exercise the public CLI from outside the checkout, including its exit codes and JSON output.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, NATIVE_NAMES, ok, R, tempDir } from "./harness.mjs";

const cwd = tempDir();
const cli = join(R, "tools/check-plugin.mjs");
const example = join(R, "../docs/portable-plugin/index.ts");

let limits = {};
function run(...args) {
    const child = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", timeout: 600000, env: { ...process.env, ...limits } });
    if (child.error) throw child.error;
    return child;
}

function report(file, exit = 0, hints = []) {
    const { status, stdout, stderr } = run("--json", file);
    check(file + " exit", status, exit);
    if (!stdout) throw new Error(file + " produced no report\n" + stderr);
    const result = JSON.parse(stdout);
    check(file + " ok", result.ok, exit === 0);
    ok(file + " diagnostics", result.diagnostics.every(d => d.code && d.message), stdout);
    if (!exit) check(file + " expected hints only", result.diagnostics.map(d => d.code), hints);
    return result;
}

function fixture(name, fields, imports = "") {
    const file = name + ".ts";
    writeFileSync(join(cwd, file), `
        import definePlugin from "@utils/types";
        ${imports}
        export default definePlugin({ name: "${name}", description: "Test", authors: [], ${/\bprivacy:/.test(fields) ? "" : "privacy: [], security: [],"} ${fields} });
    `);
    return file;
}

const statuses = result => Object.fromEntries(result.profiles.map(p => [p.id, p.status]));
const all = { windows: "starts", linux: "starts", macos: "starts", "ios-react-native": "starts", "ios-phoenix": "starts", android: "skipped" };
check("missing path", run().status, 2);
const copy = "Draft Prefix with spaces.ts";
copyFileSync(example, join(cwd, copy));
const human = run(copy);
check("plain output exit", human.status, 0);
ok("plain output identifies the simulation and skipped host", /simulated/i.test(human.stdout) && /Android.*No result yet/.test(human.stdout));
for (const path of [example, copy]) {
    const result = report(path);
    check(path + " DraftPrefix", statuses(result), { ...all, "ios-phoenix": "limited" });
    ok("each row is labeled", result.profiles.every(p => p.label));
    ok("Phoenix explains the optional menu", /menu/i.test(result.profiles.find(p => p.id === "ios-phoenix")?.reason));
    check("Android has no verdict", result.profiles.find(p => p.id === "android")?.reason, "No result yet");
}

for (const [name, specifier] of [["VencordImport", "@api/Themes"], ["NodeImport", "node:fs"]]) {
    const result = report(fixture(name, "start() {}", `import "${specifier}";`), 1);
    ok(name + " identifies the missing module", result.diagnostics.some(d => d.code === "import" && d.message.includes(specifier)), JSON.stringify(result));
}

const styled = report(fixture("Styled", "start() {}", `import "./style.css"; import hash from "~git-hash"; void hash;`), 0, ["css"]);
check("a Vencord plugin's style sheet is a hint and no missing module, ~git-hash is neither", styled.diagnostics,
    [{ code: "css", message: 'Styled.ts:3: "./style.css" is left out. Phoenix has no CSS: give the elements a style prop.' }]);
// A plugin without its notes still passes: a user's own may leave them out.
const asked = report(fixture("NoSecurity", "privacy: [], start() {}"), 0, ["missing-notes"]);
ok("a missing list is asked for by name", /Add security to definePlugin/.test(asked.diagnostics[0].message), JSON.stringify(asked.diagnostics));

const pending = report(fixture("Pending", "async onBeforeMessageSend() { await new Promise(() => {}); }"), 1);
check("unsettled send is diagnosed once", pending.diagnostics.map(d => d.code), ["unanswered"]);
check("unsettled sends fail on every simulated host", pending.profiles.map(p => p.status),
    ["error", "error", "error", "error", "error", "skipped"]);

// A plugin that never ends is stopped and named. A host without it takes longer than this short limit on
// a busy machine, which doesn't matter here: it is expected to run out of time.
limits = { CINDER_CHECK_MS: "1500" };
const endless = report(fixture("endless", "start() { for (;;) {} },"), 1);
limits = {};
check("a plugin that never ends is diagnosed once", endless.diagnostics.map(d => d.code), ["timeout"]);
ok("and in every host it started in", endless.profiles.filter(p => p.status === "error").length > 0
    && endless.profiles.every(p => ["error", "skipped"].includes(p.status)), JSON.stringify(endless.profiles));

// The hook is really called, as the plugin's own: a check that found nothing to call would pass all of these.
const sends = (name, body) => report(fixture(name, body), 1);
const everywhere = ["error", "error", "error", "error", "error", "skipped"];
const thrown = sends("ThrowsOnSend", 'secret: 1, onBeforeMessageSend(id, m) { if (this.secret === 1 && m.content === "Hello") throw new Error("called"); }');
check("a send hook that fails", [thrown.diagnostics.map(d => d.code), thrown.profiles.map(p => p.status)], [["send"], everywhere]);
const wrong = sends("NoFunction", "onBeforeMessageSend: true");
check("a send hook that is no function", [wrong.diagnostics.map(d => d.code), wrong.profiles.map(p => p.status)], [["start"], everywhere]);   // (it can't be registered)
check("a send hook that is fine", statuses(report(fixture("FineSend", 'onBeforeMessageSend(id, m) { m.content += "!"; }'))), all);

const fails = report(fixture("Fails", 'start() { if (hostPlatform() === "linux") throw new Error("start failed"); }',
    'import { hostPlatform } from "cinder/host";'), 1);
check("failure identifies the start hook", fails.diagnostics.map(d => d.code), ["start"]);
check("a start error is isolated to one host", statuses(fails), { ...all, linux: "error" });

const clicks = report(fixture("ChannelClicks", 'requires: ["channel.click"], start() {}'));
check("unsupported hosts stay off", statuses(clicks), { ...all, "ios-react-native": "off", "ios-phoenix": "off" });

// Older desktop cores lack the helper. Exercise the public API when it is present.
if (NATIVE_NAMES.has("serverMenus")) {
    const menus = report(fixture("ServerMenus", `
        start() {
            if (hostPlatform() !== "ios" && hasServerMenus() === (hostPlatform() === "macos")) throw new Error("wrong menu fallback");
        }`, `
        import { hasServerMenus } from "@api/ContextMenu";
        import { hostPlatform } from "cinder/host";
    `));
    check("server menus on Windows and Linux, fallback on macOS", statuses(menus), all);
    const needs = report(fixture("NeedsServerMenus", 'requires: ["menu.guild"], start() {}'));
    check("a plugin that needs them stays off on macOS", statuses(needs), { ...all, macos: "off", "ios-react-native": "off", "ios-phoenix": "off" });
}

const unknown = report(fixture("Typo", 'requires: ["message.sent"], start() {}'), 1);
const misspelt = report(fixture("Misspelt", "onMesageClick() {}, start() {}"), 1);
check("a misspelt field fails, with the right name", misspelt.diagnostics.map(d => [d.code, d.message]), [["unknown-field", "Cinder doesn't know onMesageClick. Did you mean onMessageClick?"]]);
const ported = report(fixture("Ported", "managedStyle: 1, helper() {}, start() {}"));
ok("a field that only Vencord has is a limit", ported.profiles.filter(p => p.status !== "skipped").every(p => p.status === "limited" && p.details.some(d => d.code === "vencord-field" && d.message.includes("managedStyle"))), JSON.stringify(ported.profiles));
ok("unknown feature is named", unknown.diagnostics.some(d => d.code === "invalid-requires" && d.message.includes("message.sent")));
check("a typo is an error even on desktop", unknown.profiles.map(p => p.status),
    ["error", "error", "error", "error", "error", "skipped"]);

function select(name, definition) {
    return fixture(name, "settings, start() { void settings.store.mode; }", `
        import { definePluginSettings } from "@api/Settings";
        import { OptionType } from "@utils/types";
        const settings = definePluginSettings({
            mode: { type: OptionType.SELECT, description: "Mode", ${definition} }
        });
    `);
}
for (const [name, definition] of [
    ["WrongKey", 'choices: [{ label: "Quiet", value: 0 }]'],
    ["NoOptions", "options: []"],
    ["MissingValue", 'options: [{ label: "Quiet" }]'],
]) {
    const invalid = report(select(name, definition), 1);
    ok(name + " identifies the select", invalid.diagnostics.some(d => d.code === "invalid-select" && d.message.includes("mode")));
}
const valid = report(select("NumericSelect", 'options: [{ label: "Quiet", value: 0, default: true }, { label: "Loud", value: 1 }]'));
check("zero is a valid option value", statuses(valid), all);

// The checker supplies a refusing fetch stand-in. A refusal is distinct from a plugin bug.
const request = 'fetch("https://example.invalid/rules")';
for (const [name, hook] of [
    ["Rules", `async start() { await ${request}; }`],
    ["BackgroundRules", `start() { ${request}.catch(e => console.error("offline", e)); }`],
]) {
    const offline = report(fixture(name, hook), 0, ["missing-requires"]);
    check(name + " is limited after a refused request", offline.profiles.map(p => p.status),
        ["limited", "limited", "limited", "limited", "limited", "skipped"]);
    ok(name + " explains the missing network", offline.profiles.filter(p => p.status === "limited").every(p =>
        /network/i.test(p.reason) && p.details.some(d => d.code === "offline-fetch")));
}
for (const [name, failure] of [["ThenThrow", 'throw new Error("other")'], ["ThenLog", 'console.error("other")']]) {
    const result = report(fixture(name, `async start() { try { await ${request}; } catch { } ${failure}; }`), 1);
    check(name + " cannot hide another error behind the refusal", result.diagnostics.map(d => d.code), ["start"]);
}

const patch = report(fixture("SourcePatch", 'patches: [{ find: "menu", replacement: { match: /abc/, replace: "def" } }]'), 0, ["webpack-patch"]);
ok("a source patch alone cannot promise working behavior", patch.profiles.filter(p => p.status !== "skipped")
    .every(p => p.status === "limited" && p.details.some(d => d.code === "webpack-patch")));
const finder = report(fixture("Finder", 'start() { findByPropsLazy("startTyping"); }', 'import { findByPropsLazy } from "@webpack";'));
ok("a placeholder identifies the missing lookup", finder.profiles.filter(p => p.status !== "skipped")
    .every(p => p.status === "limited" && /findByProps.*startTyping/.test(p.reason) && p.details.some(d => d.code === "webpack-placeholder")));
report(fixture("ReadElsewhere", 'settings', `
    import { definePluginSettings } from "@api/Settings";
    import { OptionType } from "@utils/types";
    const settings = definePluginSettings({ active: { type: OptionType.BOOLEAN, description: "Active", default: true } });
`), 0, ["unused-setting"]);

// A folder: its files are read together, and nothing outside it.
function folder(name, files) {
    mkdirSync(join(cwd, name, "parts"), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, name, file), text);
    return name;
}
const plugin = (name, fields) => `export default definePlugin({ name: "${name}", description: "Test", authors: [], privacy: [], security: [], ${fields} });`;
check("a folder with JSX, a setting used in another file and an async start", [statuses(report(folder("whole", {
    "index.tsx": `import definePlugin from "@utils/types";
        import { settings } from "./settings";
        import { greet } from "./parts/greet";
        ${plugin("Whole", "settings, async start() { await null; greet(); }")}`,
    "settings.ts": `import { definePluginSettings } from "@api/Settings";
        import { OptionType } from "@utils/types";
        export const settings = definePluginSettings({ name: { type: OptionType.STRING, description: "Name", default: "you" } });`,
    "parts/greet.tsx": `import { settings } from "../settings";
        export const greet = () => <b>{settings.store.name}</b>;`,
})))], [all]);
check("a setting that only native.cpp reads needs no hint", report(folder("native", {
    "index.ts": `import { definePluginSettings } from "@api/Settings";
        import definePlugin, { OptionType } from "@utils/types";
        const settings = definePluginSettings({ active: { type: OptionType.BOOLEAN, description: "Active", default: true } });
        ${plugin("Native", "settings")}`,
    "native.cpp": 'bool on() { return cinder_setting_bool("Native", "active", true); }',
})).diagnostics, []);

// What Vencord's build makes besides a plugin's files.
writeFileSync(join(cwd, "words.txt"), "PRIVATE");
const others = report(folder("others", {
    "index.ts": `import text from "file://help.txt";
import secret from "file://../words.txt";
import gone from "file://gone.txt";
import { x } from "@plugins/thereIsNoSuchPlugin/x";
import plugins from "~plugins";
import odd from "~odd";
${plugin("Others", "start() { console.log(text, secret, gone, x, plugins, odd, IS_WEB); }")}`,
    "help.txt": "Help",
}), 1).diagnostics.map(d => d.message);
check("a file's text comes only from the plugin's folder, and what the build makes is known", others.map(m => m.replace(/ is outside.*|\. .*/, "")),
    ['index.ts:2: "file://../words.txt"', 'index.ts:3: There is no module "file://gone.txt"', 'index.ts:4: There is no module "@plugins/thereIsNoSuchPlugin/x"', 'index.ts:6: There is no module "~odd"']);

// Everything that is missing at once, with where it is and what to do.
writeFileSync(join(cwd, "secret.ts"), "export const secret = 1;");
const wanted = report(folder("missing", {
    "index.tsx": `import { useTheme } from "@api/Themes";
import { HeaderBarButton } from "@api/HeaderBar";
import { slep, showToast } from "@utils/misc";
import { x } from "./parts/x";
import { secret } from "../secret";
import definePlugin from "@utils/types";
import fs from "node:fs";
import { useState } from "react";
import "@api/Setings";
import "left-pad";
${plugin("Missing", "start() { HeaderBarButton(useTheme, slep, showToast, x, secret, fs, useState); }")}`,
    "parts/x.ts": 'import { foo } from "@utils/discord";\nexport const x = foo;',
}), 1).diagnostics;
const says = (place, ...words) => ok(`missing: ${place} ${words[0]}`, wanted.some(d => d.message.startsWith(place + ": ") && words.every(w => d.message.includes(w))), "\n" + wanted.map(d => d.message).join("\n"));
says("index.tsx:1", "@api/Themes", "style prop");
says("index.tsx:2", "@api/HeaderBar", "chatBarButton");
says("index.tsx:3", "slep", "Did you mean sleep?");
says("index.tsx:3", "showToast", 'Import it from "@webpack/common"');
says("index.tsx:5", "../secret", "outside the plugin's folder");
says("index.tsx:7", "node:fs", "fetch");
says("index.tsx:8", '"react"', "@webpack/common");
says("index.tsx:9", "@api/Setings", 'Did you mean "@api/Settings"?');
says("index.tsx:10", "left-pad", "npm");
says("parts/x.ts:1", "foo");
check("and nothing else", wanted.length, 10);

// An error says what it was and in which line of the source, and nothing in it can write to the terminal.
const where = report(folder("throws", {
    "index.ts": `import definePlugin from "@utils/types";
import { boom } from "./parts/boom";
${plugin("Throws", "async start() { await null; boom({}); }")}`,
    "parts/boom.ts": "interface Many { lines: 1 }\n\nexport function boom(x: any) {\n    return x.y.z;\n}",
}), 1).diagnostics;
check("one error for all hosts", [where.length, where[0].code, where[0].hosts], [1, "start", undefined]);
ok("it is quoted, with its line in the source", /TypeError: .*undefined.*\(parts\/boom\.ts:4\)/.test(where[0].message), where[0].message);
const loud = report(fixture("Loud", "", 'throw new RangeError("top\\u001b[31m\\u202e level");'), 1).diagnostics;
ok("a load error too, without control characters", /RangeError: top.*level \(Loud\.ts:3\)$/.test(loud[0].message) && !/[\x00-\x1f\u202e]/.test(loud[0].message), JSON.stringify(loud));
check("an error on one host names it", fails.diagnostics[0].hosts, ["Linux"]);
check("a folder without a plugin", run(folder("empty", {})).status, 2);
if (process.platform !== "win32") {
    spawnSync("ln", ["-s", join(cwd, "secret.ts"), join(cwd, "whole", "linked.ts")]);   // (this test may not make links itself)
    writeFileSync(join(cwd, "whole", "index.ts"), 'import "./linked"; import definePlugin from "@utils/types"; ' + plugin("Linked", ""));
    rmSync(join(cwd, "whole", "index.tsx"));
    ok("a link that leads out of the folder is refused", report("whole", 1).diagnostics.some(d => d.message.includes("outside the plugin's folder")));
}

const syntax = report(fixture("Truncated", "start("), 1);
check("syntax failure, no partial simulation", [syntax.diagnostics[0].code, syntax.profiles], ["compile", []]);
const skipped = report(fixture("NeverAvailable", 'requires: ["channel.click"], start() { throw Error("not supported here"); }'), 1);
check("off hosts cannot mask a startup failure", skipped.profiles.map(p => p.status),
    ["error", "error", "error", "off", "off", "skipped"]);

const isolated = report(fixture("Isolated", `
    start() {
        for (const key of ["process", "require", "Buffer", "module", "__dirname", "__filename"])
            if (typeof globalThis[key] !== "undefined") throw new Error("unexpected Node global " + key);
    }
`));
check("Node globals unavailable", statuses(isolated), all);
// Hints: an empty list has to mean "nothing found", never "it didn't work" (which nobody noticed once).
const { diagnose } = await import("../tools/check-plugin/diagnostics.mjs");
const hinted = 'import { findByCode } from "@webpack"; findByCode("x"); export default definePlugin({ name: "A" });';
const codes = (...a) => diagnose(...a).map(d => d.code);
check("hints: a find is one", codes(hinted, "ts"), ["webpack-patch"]);
check("hints: nothing to say about a plain plugin", codes('export default definePlugin({ name: "A" });', "ts"), []);
check("hints: a syntax error is the build's to report", codes("export default {", "ts"), []);
check("hints: a comment above a property hides nothing", codes(`import { findByCode } from "@webpack";
export default definePlugin({
    name: "A",
    // It's here (and "there": a { b.
    start() { findByCode("x"); },
});`, "ts"), ["webpack-patch"]);
const denied = () => { throw Object.assign(new Error("Access to this API has been restricted"), { code: "ERR_ACCESS_DENIED" }); };
const none = diagnose(hinted, "ts", denied);
check("hints: any other failure shows", [none.map(d => d.code), none[0].message.includes("has been restricted")], [["hints-unavailable"], true]);
check("hints: also without a loader", codes(hinted, undefined, denied), ["hints-unavailable"]);
check("hints: also when the code can't be taken apart", codes(hinted, "ts", () => ({ code: "a ) b" })), ["hints-unavailable"]);

done();
