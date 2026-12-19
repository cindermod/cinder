// Node test: CustomCommands (Vencord's tags). Tags typed as commands
// send Vencord's response, /tags creates, lists and deletes them, MessageTags settings move over,
// and the create / edit dialog and the settings list work. Run: node runtime/test/customcommands_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeNative } from "./harness.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-customcommands-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { default as Plugin, parseTagArguments } from ${JSON.stringify(path.join(R, "plugins/customCommands/index.tsx"))};`,
    `export { FluxDispatcher } from "@webpack/common";`,
    `export { renderAll } from "cinder/ui";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

// Vencord's own code (src/plugins/customCommands/index.ts), to compare with.
const VArgumentRegex = /{{(.+?)}}/g;
function vencordParseTagArguments(message) {
    const args = [];
    for (const [, value] of message.matchAll(VArgumentRegex)) {
        const [name, defaultValue] = value.split("=").map(s => s.trim());
        if (!name) continue;
        if (args.some(arg => arg.name === name)) continue;
        args.push({ name: name.toLowerCase(), defaultValue: defaultValue ?? null });
    }
    return args;
}
function vencordResponse(message, args) {
    const findOption = (a, name, fallback) => a.find(x => x.name === name)?.value ?? fallback;
    return message
        .replace(VArgumentRegex, (fullMatch, value) => {
            const [argName, defaultValue] = value.split("=").map(s => s.trim());
            return findOption(args, argName, null) ?? defaultValue ?? fullMatch;
        })
        .replaceAll("\\n", "\n");
}

const stored = new Map();
const uiSlots = new Map();
const sent = [];
let now = 1000;
globalThis.__native = fakeNative({
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    pluginSettings: p => {
        const o = {};
        for (const [k, v] of stored) if (k.startsWith(p + ".")) o[k.slice(p.length + 1)] = JSON.parse(v);
        return Object.keys(o).length ? JSON.stringify(o) : undefined;
    },
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true,
    modalClose: key => { uiSlots.delete("modal:" + key); C.modalClosed(key); },
    rest: (id, method, url, body) => { sent.push({ method, url, body: JSON.parse(body) }); setImmediate(() => globalThis.__cinderRestDone(id, 200, "{}", "")); return true; },
}, { allowErrors: /executing command "greet" user is required/ });   // a command run without its required option
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;

// A tag saved under the plugin's old name (MessageTags), as a Vencord settings import may have it.
stored.set("MessageTags.tagsList", JSON.stringify({ greet: { name: "greet", message: "Hello {{user}}! I am feeling {{mood = great}}." } }));
const { Plugin, parseTagArguments, FluxDispatcher, renderAll } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const local = [];
FluxDispatcher.subscribe("MESSAGE_CREATE", a => local.push(a.message.content));
const run = async text => {
    sent.length = 0; local.length = 0;
    const handled = C.runCommand(text, "c1");
    await settle();
    return { handled, sent: sent.map(s => s.body.content), local: [...local] };
};
const tags = () => JSON.parse(stored.get("CustomCommands.tagsList") ?? "{}");

// ---- 1. tags as Vencord parses and fills them ----------------------------------------------------
const samples = ["Hello {{user}}! I am feeling {{mood = great}}.", "{{A}} {{a}} {{ b = x = y }} {{}} {{ = d}}", "no args\\nline two", "{{x=}} {{y= z }}"];
check("argument parsing: Vencord's", samples.map(parseTagArguments), samples.map(vencordParseTagArguments));
check("MessageTags settings moved to CustomCommands", Object.keys(tags()), ["greet"]);
check("a saved tag is a command", C.hasCommand("/greet user:Bob"), true);

let r = await run("/greet user:Bob");
check("tag: sent with the default filled in", [r.handled, r.sent], [true, [vencordResponse("Hello {{user}}! I am feeling {{mood = great}}.", [{ name: "user", value: "Bob" }])]]);
check("tag: the text Vencord sends", r.sent[0], "Hello Bob! I am feeling great.");
r = await run('/greet user:"Ann B" mood:sad');
check("tag: quoted values, default overridden", r.sent, ["Hello Ann B! I am feeling sad."]);
r = await run("/greet user:Bob ephemeral:true");
check("tag: ephemeral is only shown to you", [r.sent, r.local], [[], ["Hello Bob! I am feeling great."]]);
r = await run("/greet");
check("tag: a required argument missing", [r.sent.length, /user is required/.test(r.local[0] ?? "")], [0, true]);

// ---- 2. /tags ----------------------------------------------------------------------------------
r = await run("/tags list");
check("/tags list", r.local, ["`greet`: Hello {{user}}! I am feeling {{mood = great}}."]);
r = await run("/tags delete nope");
check("/tags delete: unknown tag", r.local, ["A Tag with the name **nope** does not exist!"]);

// ---- 3. the create dialog -------------------------------------------------------------------------
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const tick = () => { now += 300; C.tick?.(); renderAll(); };
const slotOf = prefix => [...uiSlots].find(([k, v]) => k.startsWith(prefix) && v)?.[0];
const tree = slot => JSON.parse(uiSlots.get(slot) || "null");
const click = (slot, label) => {
    const hit = nodes(tree(slot)).filter(x => x.click && text(x).trim() === label).pop();
    if (!hit) throw new Error(`no "${label}" in ${slot}: ${nodes(tree(slot)).filter(x => x.click).map(text).join(" | ")}`);
    C.uiClick(hit.click, 0); tick();
};
const input = (slot, placeholder) => nodes(tree(slot)).find(x => x.t === "input" && x.ph === placeholder);
const type = (slot, placeholder, value) => { C.uiInput(input(slot, placeholder).id, value); tick(); };
const clickable = (slot, label) => nodes(tree(slot)).some(x => x.click && text(x).trim() === label);

r = await run("/tags create");
tick();
let modal = slotOf("modal:");
check("/tags create opens the dialog", !!modal && text(tree(modal)).includes("Create New Tag"), true);
check("dialog: Create is off while empty", clickable(modal, "Create"), false);
type(modal, "greet", "shout");
type(modal, "Hello {{user}}! I am feeling {{mood = great}}.", "{{who}} {{ephemeral}}");
check("dialog: ephemeral is reserved", [text(tree(modal)).includes('The argument name "ephemeral" is reserved'), clickable(modal, "Create")], [true, false]);
type(modal, "Hello {{user}}! I am feeling {{mood = great}}.", "HEY {{who = all}}\\nok");
check("dialog: detected arguments", text(tree(modal)).includes("— who (default: all)"), true);
click(modal, "Create");
check("dialog: Create saves the tag and closes", [tags().shout, slotOf("modal:")], [{ name: "shout", message: "HEY {{who = all}}\\nok" }, undefined]);
r = await run("/shout");
check("new tag works at once (\\n is a new line)", r.sent, ["HEY all\nok"]);

// ---- 4. the settings list: edit, rename, delete --------------------------------------------------
C.settingsExpanded("CustomCommands", true);
tick();
const list = "setting:CustomCommands:tagComponent";
check("settings: tags listed", ["Registered Tags", "greet", "shout"].every(s => text(tree(list)).includes(s)), true);
const editOf = name => {
    const card = nodes(tree(list)).find(x => !x.click && (x.c ?? []).some(k => text(k).trim() === name) && nodes(x).some(k => k.click && text(k).trim() === "Edit"));
    const hit = nodes(card).find(k => k.click && text(k).trim() === "Edit");
    C.uiClick(hit.click, 0); tick();
};
editOf("shout");
modal = slotOf("modal:");
check("edit: dialog filled in", [text(tree(modal)).includes("Edit Tag"), input(modal, "greet")?.v, input(modal, "Hello {{user}}! I am feeling {{mood = great}}.")?.v], [true, "shout", "HEY {{who = all}}\\nok"]);
type(modal, "greet", "yell");
click(modal, "Save");
check("edit: renamed (old name gone)", [Object.keys(tags()).sort(), C.hasCommand("/shout"), C.hasCommand("/yell")], [["greet", "yell"], false, true]);
editOf("yell");
modal = slotOf("modal:");
type(modal, "greet", "greet");
check("edit: overwrite notice", text(tree(modal)).includes('A tag with the name "greet" already exists and will be overwritten.'), true);
click(modal, "Cancel");
check("edit: cancel changes nothing", [Object.keys(tags()).sort(), slotOf("modal:")], [["greet", "yell"], undefined]);
const del = nodes(tree(list)).find(x => !x.click && (x.c ?? []).some(k => text(k).trim() === "yell") && nodes(x).some(k => k.click && text(k).trim() === "Delete"));
C.uiClick(nodes(del).find(k => k.click && text(k).trim() === "Delete").click, 0); tick();
check("settings: Delete removes the tag and its command", [Object.keys(tags()), C.hasCommand("/yell")], [["greet"], false]);
r = await run("/tags delete greet");
check("/tags delete", [r.local, Object.keys(tags()), C.hasCommand("/greet")], [["Successfully deleted the tag **greet**!"], [], false]);
r = await run("/tags list");
check("/tags list: none left", r.local, ["Woops! There are no tags yet, use `/tags create` to create one!"]);

// ---- 5. stopping the plugin unregisters the tags ------------------------------------------------
stored.set("CustomCommands.tagsList", JSON.stringify({ a: { name: "a", message: "x" } }));
Plugin.stop(); Plugin.start();
check("start registers saved tags", C.hasCommand("/a"), true);
Plugin.stop();
check("stop unregisters them", C.hasCommand("/a"), false);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
