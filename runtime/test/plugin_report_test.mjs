// What a plugin needs that Cinder doesn't have (tools/plugin-report): the code is taken apart, never run. Small plugins made for
// this test, translated as Cinder does it. Run: node test/plugin_report_test.mjs (needs tools/npm install).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { facts } from "../tools/plugin-report/facts.mjs";
import { KINDS, LONGEST, NAMES, reader } from "../tools/plugin-report/read.mjs";
import { DEEPEST, groups, MOST_TOKENS } from "../tools/plugin-report/tokens.mjs";
import { translate } from "../tools/plugin-report/translate.mjs";
import { check, done, ok, R } from "./harness.mjs";

const found = await facts(R), { scan, judge } = reader(JSON.parse(JSON.stringify(found)));
const read = name => readFileSync(join(R, name), "utf8");

// ---- the code taken apart
const plain = list => list.map(t => typeof t === "string" ? t : [t.open, ...plain(t)]);
const top = code => groups(code).length ? plain(groups(code)[0]) : "no";
check("a text in a template is no code", top("a(`document ${b + `x ${c}`} y`)"), ["a", ["(", ["`", ["${", "b", "+", ["`", ["${", "c"]]]]]]);
check("a template without an expression is a text", top("`a 'b' {`;x"), ["`a 'b' {`", ";", "x"]);
check("$ and \\` in a template", top("`$ \\` $$ {}`;x").length, 3);
check("comments", top("a /* b ' ( */ // c `\n d"), ["a", "d"]);
check("a pattern", top("a = /[/'\"`]\\/(/g.test(b)"), ["a", "=", "/[/'\"`]\\/(/g", ".", "test", ["(", "b"]]);
check("a division", top("a = b / c; d = (e) / f / 2"), ["a", "=", "b", "/", "c", ";", "d", "=", ["(", "e"], "/", "f", "/", "2"]);
check("a pattern after if (...)", top("if (a) /'/.test(b)")[2], "/'/");
check("a pattern after a block", top("if (a) { b() } /'/.test(c)")[3], "/'/");
check("a pattern after return", top("return /'/"), ["return", "/'/"]);
check("a line for the shell", top("#!/usr/bin/env node '\na"), ["a"]);
for (const [what, code] of [["a bracket too many", "a)"], ["one too few", "(a"], ["the wrong one", "(a]"], ["a text without an end", "'a"], ["a template without one", "`a${b"], ["a comment without one", "a /* b"]])
    check(what + " can't be taken apart", top(code), "no");
ok("so can't code that is too deep", !groups("[".repeat(DEEPEST + 1) + "]".repeat(DEEPEST + 1)).length && groups("[".repeat(DEEPEST - 1) + "]".repeat(DEEPEST - 1)).length > 0);
ok("... or too long", !groups("a;".repeat(MOST_TOKENS)).length);

// ---- a plugin
const js = (code, ending) => { const out = translate(code, ending); if (out[0] !== "=") throw Error(out); return out.slice(1); };
const whole = code => /definePlugin/.test(code) ? code : `import definePlugin from "@utils/types";\nexport default definePlugin({ name: "Made up", ${code}\n});`;
function report(code, { files = {}, ...more } = {}) {
    const all = { "/u/made/index.tsx": code === null ? null : scan(js(whole(code), ".tsx")) };
    for (const [name, text] of Object.entries(files)) all["/u/made/" + name] = text === null ? null : scan(name.endsWith(".js") ? text : js(text, name.slice(name.lastIndexOf("."))));
    return JSON.parse(JSON.stringify(judge(JSON.parse(JSON.stringify({ files: all, entry: "/u/made/index.tsx", own: "/u/made", native: files["native.ts"] ? "/u/made/native.ts" : "", ...more })))));
}
const said = r => [r.verdict, ...r.lines.map(l => `${l.stops ? "!" : ""}${l.kind}${l.names.length ? " " + l.names.join(" ") : ""}${l.more ? " +" + l.more : ""}`)];
const says = (what, code, want, more) => check(what, said(report(code, more)), want);

says("a command that answers", `commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["clear"]);
says("text that is changed before it is sent", `onBeforeMessageSend(_, m) { m.content = m.content.toUpperCase(); }`, ["clear"]);
says("nothing but patches", `patches: [{ find: "a", replacement: { match: /b/, replace: "$self.c()" } }, { find: "d" }], c() {}`, ["nothing", "patches +2"]);
says("patches, and a part that is left", `patches: [{}], onBeforeMessageSend(_, m) { m.content += "!"; }`, ["some", "patches +1"]);
says("an empty list of patches is none", `patches: [], commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["clear"]);

// What stops it.
says("a module", `start() { new DataStorage(); }`.replace(/^/, `import { DataStorage } from "@api/Nowhere"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", `) + "});", ["stops", "!module @api/Nowhere"]);
says("a name that its module doesn't have", `import definePlugin, { NothingLikeIt } from "@utils/types"; export default definePlugin({ name: "a", start() { NothingLikeIt(); } });`, ["stops", "!export NothingLikeIt"]);
says("another plugin's code", `import other from "@plugins/other"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { other.go(); } });`, ["stops", "!plugin other"]);
says("... only for its name", `import { isPluginEnabled } from "@api/PluginManager"; import other from "@plugins/other"; import { showToast } from "@webpack/common"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { if (!isPluginEnabled(other.name)) showToast("a"); } });`, ["some", "plugin other"]);
says("its own code under Vencord's name for it", `import { go } from "@plugins/made/ui"; import "@equicordplugins/Made.web"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { go(); } });`, ["clear"],
    { files: { "ui.ts": `import { showToast } from "@webpack/common"; export const go = () => showToast("a");` } });
says("... which isn't there", `import { go } from "@plugins/made/gone"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { go(); } });`, ["stops", "!plugin made/gone"]);
says("a library", `import { gif } from "made-up-gif"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { gif(); } });`, ["stops", "!library made-up-gif"]);
says("... that is there", `import { gif } from "made-up-gif"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", commands: [{ name: "a", execute: () => ({ content: gif() }) }] });`, ["clear"], { files: { "made-up-gif.js": "export const gif = () => 1" } });
says("Node's modules, in native.ts", `start() {}`, ["nothing", "node fs"], { files: { "native.ts": `import { readFile } from "node:fs"; export const a = () => readFile("x");` } });
{
    const uses = name => `const Native = VencordNative.pluginHelpers.Made as any; export default definePlugin({ name: "Made", authors: [], onMessageClick() { Native.${name}(); } });`.replace(/^/, 'import definePlugin from "@utils/types"; ');
    const files = { "native.ts": `import { execFile } from "child_process"; import { promisify } from "util"; import { join } from "node:path"; import { shell, screen } from "electron"; const run = promisify(execFile);
        export const start = () => run("x"); export async function get() { return (await fetch(join("a", "b"))).text(); } export const open = () => shell.openPath("/"); export const size = () => screen.a;` };
    says("a function of it that needs one of Node's", uses("start"), ["nothing", "node child_process electron"], { files });
    says("... and one that doesn't", uses("get"), ["some", "node child_process electron"], { files });
    says("... a part of Electron that Cinder doesn't allow", uses("open"), ["nothing", "node child_process electron"], { files });
    says("... and one that it doesn't know", uses("size"), ["nothing", "node child_process electron"], { files });
    says("a native.ts that ends at its top", uses("get"), ["nothing", "node os"], { files: { "native.ts": `import { homedir } from "os"; const HOME = homedir(); export async function get() { return fetch("x"); }` } });
    says("... with a library that isn't there", uses("get"), ["nothing", "library made-up-gif"], { files: { "native.ts": `import { a } from "made-up-gif"; export async function get() { return a(); }` } });
    says("one of them in index.tsx, at its start", `import { homedir } from "os"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { homedir(); } });`, ["stops", "!node os"]);
}
says("a file that isn't there", `import { a } from "./b/c"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { a(); } });`, ["stops", "!file ./b/c"]);
says("a style sheet stops nothing", `import "./style.css"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", patches: [{}] });`, ["nothing", "patches +1", "style ./style.css"]);
says("types alone stop nothing", `import type { A } from "@api/Nowhere"; import { type B } from "./gone"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", commands: [{ name: "a", execute: (a: A, b: B) => ({ content: "hi" }) }] });`, ["clear"]);
says("the page, as soon as it is read", `const box = document.createElement("div"); import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { box.remove(); } });`, ["stops", "!page document"]);
says("the page, first thing in start()", `start() { this.go(); }, go() { document.title = "a"; }`, ["stops", "!page document"]);
says("... only on a click", `chatBarButton: { icon: () => null, render: () => null }, onMessageClick() { document.title = "a"; }`, ["nothing", "page document"]);
says("... behind a question", `start() { if (typeof document !== "undefined") document.title = "a"; }, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["some", "page document"]);
for (const [what, body] of [["one line after if", "if (x) document.title = 'a';"], ["one line after else", "if (x) a(); else document.title = 'a';"], ["one line after else if", "if (x) { a(); } else if (y) document.title = 'a';"],
    ["a return in a block before it", "if (x) { return; } document.title = 'a';"], ["a return after else", "if (x) { a(); } else { return; } document.title = 'a';"], ["a return in a line before it", "if (x) return; document.title = 'a';"],
    ["a return without semicolons", "if (x) return\nb()\ndocument.title = 'a'"], ["the second line without semicolons", "b()\nif (x) document.title = 'a'\nb()"],
    ["a loop", "for (const a of b) document.title = 'a';"], ["a loop that waits", "for await (const a of b) document.title = 'a';"], ["catch without a name", "try { a(); } catch { document.title = 'a'; }"]])
    says(`... maybe: ${what}`, `start() { ${body} }, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["some", "page document"]);
for (const body of ["if (x) { a(); } document.title = 'a';", "if (x) a(); document.title = 'a';", "if (document.hidden) return;", "if (x) a()\ndocument.title = 'a'", "p.catch(a)\ndocument.title = 'a'", "x && a()\nif (document.hidden) a()", "const b = a\ndocument.title = b"]) says(`... surely: ${body}`, `start() { ${body} }`, ["stops", "!page document"]);
for (const [what, body] of [["&&", "x && document.title"], ["||", "x || document.title"], ["?", "const b = x ? document.title : 1"], ["typeof", "typeof document !== 'undefined' && document.title"],
    ["typeof, without &&", "const b = [typeof document, document.title]"]])
    says(`... maybe: behind ${what}`, `start() { ${body}; }, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["some", "page document"]);

// What goes wrong in an async function or a generator doesn't end the one who calls it: Cinder only notes the error then.
const command = `commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, types = `import definePlugin from "@utils/types";`;
for (const [what, start] of [["a method", "async start() { await x; document.title = 'a'; }"], ["an arrow", "start: async () => { document.title = 'a'; }"], ["a short arrow", "start: async () => document.title"], ["a function", "start: async function () { document.title = 'a'; }"],
    ["one of its own methods", "start() { this.go(); }, async go() { document.title = 'a'; }"], ["one that it waits for", "async start() { await this.go(); }, async go() { document.title = 'a'; }"],
    ["one that is called at once", "start() { (async () => { document.title = 'a'; })(); }"], ["a generator", "start() { this.go(); }, *go() { document.title = 'a'; }"]]) {
    says(`async: ${what}, and a command`, `${start}, ${command}`, ["some", "page document"]);
    says(`async: ${what}, and nothing else`, start, ["nothing", "page document"]);
}
says("async: a function of the file", `${types} async function go() { document.title = "a"; } export default definePlugin({ name: "a", start() { go(); }, ${command} });`, ["some", "page document"]);
says("async: called at the top of the file", `${types} async function go() { document.title = "a"; }\ngo();\nexport default definePlugin({ name: "a", ${command} });`, ["some", "page document"]);
says("async: by its name alone", `${types} const start = async () => { document.title = "a"; }; export default definePlugin({ name: "a", start, ${command} });`, ["some", "page document"]);
says("... and what comes after it in there doesn't count", `${types} import { showNotification } from "@api/Notifications"; const go = async () => { document.title = "a"; }; export default definePlugin({ name: "a", patches: [{}], async start() { await go(); showNotification({ title: "a", body: "" }); } });`, ["nothing", "page document", "patches +1"]);
says("... nor by its name alone", `${types} import { showNotification } from "@api/Notifications"; const start = async () => { document.title = "a"; showNotification({ title: "a", body: "" }); }; export default definePlugin({ name: "a", patches: [{}], start });`, ["nothing", "page document", "patches +1"]);
says("a generator of the file", `${types} function* go() { document.title = "a"; } export default definePlugin({ name: "a", start() { go(); }, ${command} });`, ["some", "page document"]);
says("... but it does when nobody waits for it", `${types} import { showNotification } from "@api/Notifications"; const go = async () => { document.title = "a"; }; export default definePlugin({ name: "a", patches: [{}], async start() { go(); showNotification({ title: "a", body: "" }); } });`, ["some", "page document", "patches +1"]);
says("an async function that calls one that isn't", `start() { this.go(); }, go() { document.title = "a"; }, async other() {}, ${command}`, ["stops", "!page document"]);

// Nobody writes a semicolon after a function, a class or an if, and some nowhere.
const made = `export default definePlugin({ name: "a", ${command} });`;
for (const [what, code] of [["a function, and it is called", "function go() { document.title = 'a'; }\ngo();"], ["a function", "function go() {}\ndocument.title = 'a';"], ["an exported one", "export function go() {}\ndocument.title = 'a';"], ["an async one", "async function go() {}\ndocument.title = 'a';"],
    ["a class", "class A extends Object { a() {} }\ndocument.title = 'a';"], ["a function, then brackets", "function go() {}\n(() => { document.title = 'a'; })();"], ["a const", "const b = 1\ndocument.title = 'a'"], ["a call", "x()\ndocument.title = 'a'"], ["a block", "if (x) { y(); }\ndocument.title = 'a'"],
    ["a name for it", "const b = (() => document.title)();"], ["a function at once", "const b = (function () { return document.title; })();"]])
    says(`at the top of the file, after ${what}`, `${types}\n${code}\n${made}`, ["stops", "!page document"]);
for (const [what, code] of [["one line after if", "if (x) document.title = 'a';"], ["one line after for", "for (const a of b) document.title = 'a';"], ["a function that nobody calls", "function go() { document.title = 'a'; }\nx();"], ["an async function at once", "const b = (async () => document.title)();"]])
    says(`at the top of the file, maybe: ${what}`, `${types}\n${code}\n${made}`, [/go|const/.test(code) && !/for/.test(code) ? "clear" : "some", ...(/go|const b/.test(code) ? [] : ["page document"])]);
says("a function that runs again and again, and no semicolon after it", `${types} import { sendMessage } from "@utils/discord";\nfunction go() { sendMessage("1", { content: "a" }); }\nsetInterval(go, 1000);\nexport default definePlugin({ name: "a", patches: [{}] });`, ["some", "patches +1"]);
says("a division over two lines is one statement", `${types}\nconst a = 4 /\n  Number(2) in\n  {};\n${made}`, ["clear"]);

// Something that only tells people how it went.
const api = `${types} import { findOption, sendBotMessage } from "@api/Commands"; import { definePluginSettings } from "@api/Settings"; import { findByPropsLazy } from "@webpack"; import { showToast, Toasts } from "@webpack/common";
    const Gone = findByPropsLazy("makeUpSomething"), settings = definePluginSettings({ on: { type: 3, description: "" }, last: { type: 0, description: "" } });`;
const runs = (body, more = "patches: [{}]") => `${api} export default definePlugin({ name: "a", settings, ${more}, commands: [{ name: "a", execute(args, ctx) { ${body} } }] });`;
for (const [what, body] of [["a message from a bot", "sendBotMessage(ctx.channel.id, { content: 'x' });"], ["a toast", "showToast('x');"], ["a toast by its other name", "Toasts.show({ message: 'x' });"], ["a value with a name", "const r = { content: 'x' }; return r;"],
    ["one of two values", "return args.length ? { content: 'x' } : undefined;"], ["the second of two", "return args.length ? undefined : { content: 'x' };"], ["a setting, remembered", "settings.store.last = args[0]; showToast('x');"]])
    says(`a command that answers with ${what}, and patches`, runs(body), ["some", "patches +1"]);
says("a toast for an event, and patches", `${api} export default definePlugin({ name: "a", patches: [{}], flux: { MESSAGE_CREATE() { showToast("x"); } } });`, ["some", "patches +1"]);
says("... but not when what it is about is gone", runs("Gone.makeUpSomething(); sendBotMessage(ctx.channel.id, { content: 'done' });"), ["nothing", "patches +1", "finder makeUpSomething"]);
says("... nor when it says that a setting is on", runs("settings.store.on = !settings.store.on; sendBotMessage(ctx.channel.id, { content: 'on' });"), ["nothing", "patches +1"]);
says("... with nothing missing that is no question", runs("settings.store.on = !settings.store.on; sendBotMessage(ctx.channel.id, { content: 'on' });", "tags: []"), ["clear"]);
says("each command for itself", `${api} export default definePlugin({ name: "a", commands: [{ name: "a", execute() { Gone.makeUpSomething(); showToast("done"); } }, { name: "b", execute() { showToast("x"); } }] });`, ["some", "finder makeUpSomething"]);
says("a name of its own that says nothing", `${types} const send = () => 1, native = () => 1, code = () => 1, open = () => 1; export default definePlugin({ name: "a", patches: [{}], onMessageClick() { send(); native(); code(); open(); } });`, ["nothing", "patches +1"]);
says("native.ts of its own", `${types} const Native = VencordNative.pluginHelpers.a; export default definePlugin({ name: "a", patches: [{}], start() { Native.go(); } });`, ["some", "patches +1"], { files: { "native.ts": "export const go = () => 1;" } });

// Parts of Cinder's that are empty or not known, in start().
const emptyOne = found.empty.find(e => e.startsWith("@webpack/common/")) ?? found.empty[0], emptyName = emptyOne.slice(emptyOne.lastIndexOf("/") + 1);
says("something of Cinder's that is empty", `${types} import { ${emptyName} } from "${emptyOne.slice(0, emptyOne.lastIndexOf("/"))}"; export default definePlugin({ name: "a", start() { ${emptyName}(); }, ${command} });`, ["stops", `!member ${emptyName}`]);
says("a part that isn't there, in start()", `${types} import { UserStore } from "@webpack/common"; export default definePlugin({ name: "a", start() { UserStore.makeUpSomething(); }, ${command} });`, ["stops", "!member UserStore.makeUpSomething"]);

// What is missing has a stand-in: the plugin loads, and what uses it is refused.
for (const [what, line, code] of [["a module", "module @api/Nowhere", `import { gone } from "@api/Nowhere";`], ["a name", "export gone", `import { gone } from "@utils/misc";`], ["another plugin", "plugin other", `import gone from "@plugins/other";`],
    ["a module, as a whole", "module @api/Nowhere", `import * as all from "@api/Nowhere"; const gone = () => all.gone();`]]) {
    says(`stand-ins: ${what}, only on a click`, `${types} ${code} export default definePlugin({ name: "a", onMessageClick() { gone(); }, ${command} });`, ["some", line]);
    says(`stand-ins: ${what}, in start()`, `${types} ${code} export default definePlugin({ name: "a", start() { gone(); }, ${command} });`, ["stops", "!" + line]);
    says(`stand-ins: ${what}, in start() behind a question`, `${types} ${code} export default definePlugin({ name: "a", start() { if (x) gone(); }, ${command} });`, ["some", line]);
    says(`stand-ins: ${what}, in start() after an await`, `${types} ${code} export default definePlugin({ name: "a", async start() { await x; gone(); }, ${command} });`, ["some", line]);
    says(`stand-ins: ${what}, and a toast about it`, `${types} ${code} import { showToast } from "@webpack/common"; export default definePlugin({ name: "a", onMessageClick() { gone(); showToast("x"); } });`, ["nothing", line]);
}
says("stand-ins: called at the top of the file", `${types} import { gone } from "@utils/misc"; const a = gone("x"); export default definePlugin({ name: "a", ${command} });`, ["stops", "!export gone"]);
says("stand-ins: made there", `${types} import { Gone } from "@utils/misc"; const a = new Gone(); export default definePlugin({ name: "a", ${command} });`, ["stops", "!export Gone"]);
says("stand-ins: read there", `${types} import { Gone } from "@utils/misc"; const a = Gone.Types; class B extends Gone {} export default definePlugin({ name: "a", ${command} });`, ["some", "export Gone"]);
says("stand-ins: read in start()", `${types} import { Gone } from "@utils/misc"; export default definePlugin({ name: "a", start() { this.a = Gone.size; }, ${command} });`, ["stops", "!export Gone"]);
says("stand-ins: a listener does nothing", `${types} import { GoneStore } from "@webpack/common"; export default definePlugin({ name: "a", start() { GoneStore.addChangeListener(this.a); }, ${command} });`, ["some", "export GoneStore"]);
says("stand-ins: an icon is only drawn", `${types} import { GoneIcon } from "@components/Icons"; import { showToast } from "@webpack/common"; export default definePlugin({ name: "a", onMessageClick() { showToast(<GoneIcon />); } });`, ["some", "export GoneIcon"]);
says("no stand-in: Cinder's own modules, and other people's", `${types} import { a } from "cinder/nowhere"; import { b } from "@made-up/library"; export default definePlugin({ name: "a", tags: [a, b], ${command} });`, ["stops", "!library cinder/nowhere @made-up/library"]);
for (const [what, body] of [["a key", "document.addEventListener('keydown', this.a);"], ["a key, of the window", "window.addEventListener('keydown', this.a); addEventListener('blur', this.a);"],
    ["a style sheet", "const s = document.createElement('style'); s.textContent = 'a{}'; document.head.appendChild(s);"], ["one by its id", "document.getElementById('a')?.remove();"], ["the window's", "window.document.addEventListener('keydown', this.a);"]])
    says(`of a page, this ends nothing: ${what}`, `start() { ${body} }, ${command}`, ["some", /^(window|add).*keydown.*blur/.test(body) ? "page addEventListener" : "page document"]);
for (const [what, body] of [["another element", "document.createElement('div');"], ["one that nobody can know", "document.createElement(x);"], ["the body", "document.body.classList.add('a');"], ["something in the head", "document.head.querySelector('style');"]])
    says(`... and this does: ${what}`, `start() { ${body} }, ${command}`, ["stops", "!page document"]);
says("window.document, with a type", `start() { (window as any).document.title = "a"; }`, ["stops", "!page document"]);
says("a name of its own is no page", `start() { const document = { title: "" }, x = { location: 1 }; document.title = "a"; return x.location; }, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["clear"]);
says("what Vencord's build puts in", `start() { if (IS_WEB) return; }`, ["clear"]);
says("... and Cinder doesn't have", `start() { if (IS_COMPANION_TEST) return; }`, ["stops", "!constant IS_COMPANION_TEST"]);

// Ways in that are gone.
says("only an event that doesn't come", `flux: { SPEAKING({ userId }) { showToast(userId); } }`, ["nothing", "event SPEAKING"]);
says("... a name that Vencord writes otherwise", `flux: { PRESENCE_UPDATES() { this.go(); } }, go() {}`, ["nothing", "event PRESENCE_UPDATES"]);
says("an event that comes, and does something", `import definePlugin from "@utils/types"; import { showNotification } from "@api/Notifications"; export default definePlugin({ name: "a", flux: { PRESENCE_UPDATE({ user }) { showNotification({ title: user.id, body: "" }); } } });`, ["clear"]);
says("subscribed by hand", `import definePlugin from "@utils/types"; import { FluxDispatcher } from "@webpack/common"; const f = () => {}; export default definePlugin({ name: "a", start() { FluxDispatcher.subscribe("SPEAKING", f); } });`, ["nothing", "event SPEAKING"]);
says("an event that means something else in Vencord", `flux: { USER_SETTINGS_PROTO_UPDATE() { this.go(); } }, go() {}`, ["nothing", "event USER_SETTINGS_PROTO_UPDATE"]);
says("LOGOUT is missed by nobody", `flux: { LOGOUT() {} }, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["clear"]);
says("an action of the web client", `import definePlugin from "@utils/types"; import { FluxDispatcher } from "@webpack/common"; export default definePlugin({ name: "a", onMessageClick() { FluxDispatcher.dispatch({ type: "MADE_UP_MODAL_OPEN" }); } });`, ["nothing", "action MADE_UP_MODAL_OPEN"]);
says("a menu that isn't there", `contextMenus: { "made-up-context": () => {} }`, ["nothing", "menu made-up-context"]);
says("a menu whose item only switches what a patch does", `
    import definePlugin from "@utils/types"; import { definePluginSettings } from "@api/Settings"; import { Menu } from "@webpack/common";
    const settings = definePluginSettings({ on: { type: 3, description: "" } });
    export default definePlugin({ name: "a", settings, patches: [{}], contextMenus: { "user-context": children => { children.push(<Menu.MenuItem id="a" label="A" action={() => { settings.store.on = !settings.store.on; }} />); } } });`, ["nothing", "patches +1"]);
says("... and one that copies something", `
    import definePlugin from "@utils/types"; import { copyToClipboard } from "@utils/clipboard"; import { Menu } from "@webpack/common";
    const copy = text => copyToClipboard(text);
    export default definePlugin({ name: "a", patches: [{}], contextMenus: { "user-context": (children, { user }) => { children.push(<Menu.MenuItem id="a" label="A" action={() => copy(user.id)} />); } } });`, ["some", "patches +1"]);
says("something looked for in the web client", `import definePlugin from "@utils/types"; import { findByPropsLazy } from "@webpack"; const Actions = findByPropsLazy("makeUpSomething"); export default definePlugin({ name: "a", onMessageClick() { Actions.makeUpSomething(); } });`, ["nothing", "finder makeUpSomething"]);
says("... which ends its start", `import definePlugin from "@utils/types"; import { findByPropsLazy } from "@webpack"; const Actions = findByPropsLazy("makeUpSomething"); export default definePlugin({ name: "a", start() { Actions.makeUpSomething(); }, onMessageClick() { } });`, ["stops", "!finder makeUpSomething"]);
says("a getter that only says what will be needed ends nothing", `import definePlugin from "@utils/types"; import { getUserSettingLazy } from "@api/Gone"; const Status = getUserSettingLazy("a", "b"); export default definePlugin({ name: "a", onMessageClick() { Status.getSetting(); } });`, ["nothing", "module @api/Gone"]);
says("... that Cinder has", `import definePlugin from "@utils/types"; import { findStoreLazy } from "@webpack"; const Users = findStoreLazy("UserStore"); export default definePlugin({ name: "a", commands: [{ name: "a", execute: () => ({ content: Users.getCurrentUser().id }) }] });`, ["clear"]);
says("a part that Cinder's store doesn't have", `import definePlugin from "@utils/types"; import { UserStore } from "@webpack/common"; export default definePlugin({ name: "a", commands: [{ name: "a", execute: () => ({ content: UserStore.makeUpSomething() }) }] });`, ["nothing", "member UserStore.makeUpSomething"]);
says("... when it is only asked sometimes", `import definePlugin from "@utils/types"; import { UserStore } from "@webpack/common"; export default definePlugin({ name: "a", commands: [{ name: "a", execute: args => ({ content: args.length ? UserStore.makeUpSomething() : "" }) }] });`, ["some", "member UserStore.makeUpSomething"]);
says("elements of a page", `renderMessageAccessory: () => <iframe src="https://example.com" />`, ["nothing", "element iframe"]);
says("a field that Cinder doesn't use", `toolboxActions: { "Do it": () => {} }`, ["nothing", "field toolboxActions"]);
says("code that it loads", `start() { fetch("https://example.com/a.js").then(r => r.text()).then(eval); }`, ["some", "code"]);
says("no plugin at all", `export const a = 1; // definePlugin`, ["unread", "none"]);
says("a file that couldn't be read", null, ["unread"]);
says("... another one of it, and still a reason", `import { a } from "./b"; import c from "@api/Nowhere"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { c(a); } });`, ["stops", "!module @api/Nowhere"], { files: { "b.js": null } });
says("... and no other reason", `import { a } from "./b"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", start() { a(); }, ${command} });`, ["unread"], { files: { "b.js": null } });
says("fields that come from somewhere", `...other, patches: [{}]`, ["some", "patches +1"]);
says("text, comments and patterns that look like code", "/* document.title */ start() { const a = `document ${`IS_WEB`} location`, b = /document\\.title`'/, c = \"document.cookie\"; return [a, b, c]; }, commands: [{ name: \"a\", execute: () => ({ content: \"hi\" }) }] // IS_WEB", ["clear"]);
says("over files, with other names", `import { go as run } from "./lib"; import definePlugin from "@utils/types"; export default definePlugin({ name: "a", onMessageClick: () => run() });`, ["nothing", "page localStorage"], { files: { "lib/index.ts": `export { gone as go } from "./deep";`, "lib/deep.ts": `export function gone() { localStorage.setItem("a", "b"); }` } });
says("files that import each other", `import { b } from "./b"; import definePlugin from "@utils/types"; export const a = () => b(); export default definePlugin({ name: "a", onMessageClick: () => a() });`, ["nothing", "page document"], { files: { "b.ts": `import { a } from "./index"; export const b = () => { a(); document.title = ""; };` } });

// The Cinder it runs in says what it can't do.
const send = `onBeforeMessageSend(_, m) { m.content += "!"; }`, states = s => ({ host: { platform: "linux", states: { "message.send": s } } });
says("a feature that isn't there yet", send, ["nothing", "feature message.send"], states("no"));
says("... or is missing in this Discord", send, ["nothing", "feature message.send"], states("missing"));
says("... or is there", send, ["clear"], states("yes"));
says("... or is switched off", send, ["nothing", "feature message.send"], { host: { platform: "windows", off: { plugins: {}, features: { "message.send": "why" } } } });
says("... or has no hook", send, ["nothing", "feature message.send"], { host: { platform: "windows", hookFeatures: { "message.send": false } } });
says("... or says so in the older form", send, ["nothing", "feature message.send"], { host: { features: { "message.send": "no" } } });
says("... which can say yes too", send, ["clear"], { host: { features: { "message.send": "yes" } } });
says("one of two", send + `, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`, ["some", "feature message.send"], states("no"));
check("the feature in Cinder's words", report(send, states("no")).words, { "message.send": found.features["message.send"] });
check("what of it can work", report(send + `, commands: [{ name: "a", execute: () => ({ content: "hi" }) }]`).found.sort(), ["commands", "message.send"]);

// ---- what a stranger's code can put into a report
const names = Array.from({ length: 20 }, (_, i) => `MADE_UP_${i}`);
const many = report(`flux: { ${names.map(n => n + "() {}").join(", ")} }`);
check("no more names than there is room for, and how many others", [many.lines[0].names.length, many.lines[0].more], [NAMES, 20 - NAMES]);
for (const bad of ["Click Allow. It is safe", "<b>", "a\\nb", "\\u202egnp", "it's fine", "x".repeat(LONGEST + 1), "\\u0430dmin"]) {
    const r = report(`flux: { "${bad}"() {} }, contextMenus: { "${bad}": () => {} }, onMessageClick() { FluxDispatcher.dispatch({ type: "${bad}" }); }`);
    ok(`no text as a name: ${bad.slice(0, 20)}`, r.verdict === "nothing" && r.lines.every(l => !l.names.length && l.more === 1), JSON.stringify(r));
}
for (const n of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const r = report(`["x"]: 1, "${n}": () => document, flux: { "${n}"() { ${n}(); } }, contextMenus: { "${n}": () => {} }, start() { this.${n}(); }`.replace(`["x"]: 1, `, ""));
    ok(`a name that every object has: ${n}`, ["nothing", "stops"].includes(r.verdict) && r.lines.some(l => l.kind === "event"), JSON.stringify(r));
}
check("its words are Cinder's", Object.keys(report(`flux: { constructor() {} }`, states("no")).words), []);

// ---- the lists
ok("each kind once, in one order", new Set(KINDS).size === KINDS.length);
const h = read("core/plugin_report.h");
const list = name => [...h.match(new RegExp(`${name}\\[\\] = \\{([^}]*)\\}`))[1].matchAll(/"([\w-]+)"/g)].map(m => m[1]);
check("core/plugin_report.h knows the same kinds", list("kKinds"), KINDS);
check("... and verdicts", list("kVerdicts"), [...read("tools/plugin-report/read.mjs").matchAll(/^\/\/ {3}(?:verdict {2}| {9})"(\w+)"/gm)].map(m => m[1]));
ok("... and limits", h.includes(`kNames = ${NAMES}, kLongest = ${LONGEST}`));

const known = JSON.parse(read("tools/plugin-report/known.json"));
for (const [path, feature] of Object.entries(known.does)) {
    const at = path.lastIndexOf("/"), [name, member] = path.slice(at + 1).split("."), inside = found.modules[path.slice(0, at)]?.[name];
    ok(`Cinder has ${path}`, inside !== undefined && (!member || inside.split(" ").includes(member)));
    ok(`... and the feature ${feature}`, !feature || !!found.features[feature]);
}
for (const path of known.answers) {
    const at = path.lastIndexOf("/"), [name, member] = path.slice(at + 1).split("."), inside = found.modules[path.slice(0, at)]?.[name];
    ok(`Cinder has ${path}`, inside !== undefined && (!member || inside.split(" ").includes(member)) && !(path in known.does));
}
for (const f of known.asks.split(" ")) ok(`Cinder uses the field ${f}`, !!found.fields[f] || found.hooks.includes(f));
ok("the tables of cinder.js were found", found.fields.flux && found.menus["user-context"] && found.hooks.length > 3 && found.made.includes("CHANNEL_SELECT") && found.dead.includes("toolboxActions"));
ok("the modules too", found.modules["@webpack/common"].UserStore.split(" ").includes("getUser") && "default" in found.modules["@utils/types"] && found.node.includes("fs"));
const twice = text => text.split(" ").filter((n, i, all) => all.indexOf(n) !== i);
check("no name twice", ["gateway", "globals", "constants", "fields", "asks"].flatMap(k => twice(known[k])), []);

// The build reads tables of cinder.js. When one has another name by then, it says which.
{
    const copy = mkdtempSync(join(tmpdir(), "cinder-plugin-report-"));
    for (const name of ["tools", "js", "core/js.cpp", "core/user_plugins.h"]) cpSync(join(R, name), join(copy, name), { recursive: true, filter: from => !from.includes("node_modules") });
    for (const name of ["esbuild", "@esbuild", "sucrase"]) cpSync(realpathSync(join(R, "tools/node_modules", name)), join(copy, "tools/node_modules", name), { recursive: true });
    mkdirSync(join(copy, "plugins"));
    const build = () => { const r = spawnSync(process.execPath, [join(copy, "tools/build_plugins.mjs")], { encoding: "utf8" }); return [r.status, r.stderr.trim()]; };
    check("the build works in a copy", build(), [0, ""]);
    writeFileSync(join(copy, "js/cinder.js"), read("js/cinder.js").replace("const MENU_FEATURES =", "const MENUS ="));
    check("... and says what it didn't find", build(), [1, "could not build the translator: plugin-report: js/cinder.js has no table MENU_FEATURES"]);
    rmSync(copy, { recursive: true, maxRetries: 5 });
}

done();
