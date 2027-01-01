// Node test: CustomCommands (Vencord's tags). Tags typed as commands
// send Vencord's response, /tags creates, lists and deletes them, MessageTags settings move over,
// and the create / edit dialog and the settings list work. Run: node runtime/test/customcommands_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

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
let enabled = true, largeText = false;
const C = bootCinder({
    now: () => now, pluginEnabled: name => name !== "CustomCommands" || enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    pluginSettings: p => {
        const o = {};
        for (const [k, v] of stored) if (k.startsWith(p + ".")) o[k.slice(p.length + 1)] = JSON.parse(v);
        return Object.keys(o).length ? JSON.stringify(o) : undefined;
    },
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true,
    largeText: () => largeText,
    modalClose: key => { uiSlots.delete("modal:" + key); C.modalClosed(key); },
    rest: (id, method, url, body) => { sent.push({ method, url, body: JSON.parse(body) }); setImmediate(() => globalThis.__cinderRestDone(id, 200, "{}", "")); return true; },
}, { allowErrors: /executing command "greet" \(a text\)$/ });   // a command run without its required option

// A tag saved under the plugin's old name (MessageTags), as a Vencord settings import may have it.
stored.set("MessageTags.tagsList", JSON.stringify({ greet: { name: "greet", message: "Hello {{user}}! I am feeling {{mood = great}}." } }));
const [{ default: Plugin, addTag, removeTag, parseTagArguments }, { FluxDispatcher }, { addSlotRenderer, renderAll }, { registerCommand, unregisterCommand }] = await bundle(["plugins/customCommands/index.tsx", "@webpack/common", "cinder/ui", "@api/Commands"]);
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [] } }));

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
const samples = ["Hello {{user}}! I am feeling {{mood = great}}.", "{{a}} {{a}} {{ b = x }}", "no args\\nline two", "{{x=}} {{y= z }}"];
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
for (const option of ["ephemeral:", "ephemeral", "ephemeral:treu", "ephemeral:true ephemeral:false", "ephemral:true"]) {
    r = await run("/greet user:Bob " + option);
    check("tag: no public send for " + option, [r.handled, r.sent, r.local.length, /ephemeral/.test(r.local[0] ?? "")], [true, [], 1, true]);
}
r = await run('/greet user:"one ephemeral: two" ephemeral:false');
check("tag: option text inside quotes stays in the value", r.sent, ["Hello one ephemeral: two! I am feeling great."]);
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

await run("/tags create");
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

// Save right after the last letter: no render in between
await run("/tags create");
tick();
modal = slotOf("modal:");
type(modal, "greet", "quick");
type(modal, "Hello {{user}}! I am feeling {{mood = great}}.", "line fou");
const create = nodes(tree(modal)).filter(x => x.click && text(x).trim() === "Create").pop().click;
C.uiInput(input(modal, "Hello {{user}}! I am feeling {{mood = great}}.").id, "line four");
C.uiClick(create, 0);
tick();
check("dialog: Create takes the letters typed just before it", tags().quick?.message, "line four");
await run("/tags delete quick");

// A list that the text filters: the row that was clicked is meant, not the one that takes its place
{
    const picked = [], rows = ["ab", "b", "bc"];
    let filter = "";
    const slot = "test:filter";
    addSlotRenderer(slot, () => ({ type: "div", props: { children: [
        { type: "input", props: { id: "filter-test", value: filter, onChange: e => { filter = e.target.value; } } },
        ...rows.filter(r => r.startsWith(filter)).map(r => ({ type: "div", props: { onClick: () => picked.push(r), children: r } })),
    ] } }));
    tick();
    const first = nodes(tree(slot)).find(x => x.click && text(x) === "ab").click;
    C.uiInput(nodes(tree(slot)).find(x => x.t === "input").id, "b");
    C.uiClick(first, 0);
    check("a click right after typing in a filter: the row that was there", picked, ["ab"]);
}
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

removeTag("a");
Plugin.start();

// The command's argument names are lowercase. Parse and substitute the same way.
check("one option per name, only the first equals sign delimits a default",
    parseTagArguments("{{A}} {{a}} {{ b = x = y }} {{}} {{ = d}}"),
    [{ name: "a", defaultValue: null }, { name: "b", defaultValue: "x = y" }]);
addTag({ name: "mixed", message: "{{Name}} {{name}} {{Url = a=b=c}} {{x=}}" });
check("mixed case, repeated arguments and defaults", (await run("/mixed name:Sam")).sent, ["Sam Sam a=b=c "]);
removeTag("mixed");
addTag({ name: "wide", message: "x".repeat(71) + "🙂!" });
check("tag list ends before a split emoji", (await run("/tags list")).local, ["`wide`: " + "x".repeat(71) + "..."]);
check("the tag still sends the full text", (await run("/wide")).sent, ["x".repeat(71) + "🙂!"]);
removeTag("wide");

// Time between clicks that are not a double click.
const clock = Date.now;
let ahead = 0;
Date.now = () => clock() + ahead;
const pause = () => { ahead += 1000; };
// A queued click from before the redraw must not act on the next tag or open a new dialog.
pause();
addTag({ name: "first", message: "one" });
addTag({ name: "second", message: "two" });
tick();
const tagButton = label => nodes(tree(list)).find(k => k.click && text(k).trim() === label).click;
const firstDelete = tagButton("Delete");
tick();
check("a redraw without a change keeps the action", tagButton("Delete"), firstDelete);
C.uiClick(firstDelete, 0); tick();
check("one Delete leaves the second row", Object.keys(tags()), ["second"]);
C.uiClick(firstDelete, 0); tick();
check("a delayed Delete cannot remove the next row", [Object.keys(tags()), C.hasCommand("/second")], [["second"], true]);
removeTag("second");
addTag({ name: "third", message: "three" });
addTag({ name: "fourth", message: "four" });
tick();
pause();
const previousEdit = tagButton("Edit");
C.uiClick(tagButton("Delete"), 0); tick();
C.uiClick(previousEdit, 0); tick();
check("a delayed Edit cannot open the next row", slotOf("modal:"), undefined);
if (slotOf("modal:")) click(slotOf("modal:"), "Cancel");
removeTag("fourth");

// Protect both the management command and a command from a different plugin.
const other = { name: "taken", description: "another plugin", execute() {} };
registerCommand(other, "Other");
const manager = C.commands.get("tags");
addTag({ name: "mine", message: "keep me" }); tick();
editOf("mine");
modal = slotOf("modal:");
for (const name of ["tags", "tags list", "tags create", "tags delete", "taken"]) {
    type(modal, "greet", name);
    check("cannot rename over /" + name, [clickable(modal, "Save"), text(tree(modal)).includes("/" + name)], [false, true]);
}
type(modal, "greet", "late");
registerCommand({ ...other, name: "late" }, "Other");
click(modal, "Save");
check("a conflict at save preserves the tag and command", [tags().mine?.message, tags().late, C.commands.get("late")?.plugin], ["keep me", undefined, "Other"]);
if (slotOf("modal:")) click(slotOf("modal:"), "Cancel");
removeTag("mine"); removeTag("late"); unregisterCommand("late");

// ---- a response of several lines ------------------------------------------------------------------
const EXAMPLE = "Hello {{user}}! I am feeling {{mood = great}}.";
addTag({ name: "lines", message: "one\\ntwo" });
tick();
editOf("lines");
modal = slotOf("modal:");
check("one line only: a new line is shown as \\n", [input(modal, EXAMPLE).v, input(modal, EXAMPLE).rows, input(modal, "greet").rows], ["one\\ntwo", 3, undefined]);
click(modal, "Cancel");
largeText = true;
editOf("lines");
modal = slotOf("modal:");
check("several lines: a new line is one", input(modal, EXAMPLE).v, "one\ntwo");
type(modal, EXAMPLE, "one\ntwo\nthree");
click(modal, "Save");
r = await run("/lines");
check("... and is sent as one", [tags().lines.message, r.sent], ["one\ntwo\nthree", ["one\ntwo\nthree"]]);
largeText = false;
editOf("lines");
modal = slotOf("modal:");
check("a build with one line keeps them too", input(modal, EXAMPLE).v, "one\\ntwo\\nthree");
click(modal, "Cancel");
removeTag("lines");

Plugin.stop();
addTag({ name: "asleep", message: "saved" });
check("editing a disabled plugin only saves", [tags().asleep?.message, C.hasCommand("/asleep")], ["saved", false]);
removeTag("asleep");
// Imported settings may already contain conflicting names. Keep them editable and register the rest.
const imported = ["tags", "taken", "free"].map(name => [name, { name, message: "imported" }]);
stored.set("CustomCommands.tagsList", JSON.stringify(Object.fromEntries(imported)));
let started = true;
try { Plugin.start(); } catch { started = false; }
check("skip conflicts without aborting startup", [started, C.hasCommand("/free"), Object.keys(tags())], [true, true, ["tags", "taken", "free"]]);
removeTag("tags");
check("deleting an imported /tags keeps management", C.commands.get("tags") === manager, true);
addTag({ name: "taken", message: "replacement" });
check("a direct edit cannot replace another command", [tags().taken?.message, C.commands.get("taken")?.command === other], ["imported", true]);
unregisterCommand("free");
registerCommand({ ...other, name: "free" }, "Other");
Plugin.stop();
check("stop leaves both other commands alone", ["free", "taken"].map(k => C.commands.get(k)?.plugin), ["Other", "Other"]);
removeTag("free"); removeTag("taken");
check("disabled deletion preserves other commands", ["free", "taken"].map(k => C.commands.get(k)?.plugin), ["Other", "Other"]);
unregisterCommand("free"); unregisterCommand("taken");

// A name with spaces wins over a shorter command. Imported tags must not shadow /tags subcommands.
enabled = false;
C.syncOne("CustomCommands");
check("disable removes management", C.hasCommand("/tags list"), false);
addTag({ name: "greet", message: "welcome" });
check("a tag created while off stays off", C.hasCommand("/greet"), false);
stored.set("CustomCommands.tagsList", JSON.stringify({ ...tags(), "tags delete": { name: "tags delete", message: "wrong" } }));
enabled = true;
C.syncOne("CustomCommands");
check("enable starts saved tags once", (await run("/greet")).sent, ["welcome"]);
r = await run("/tags delete greet");
check("a saved multiword tag cannot intercept management", [r.local, r.sent, Object.keys(tags())],
    [["Successfully deleted the tag **greet**!"], [], ["tags delete"]]);
addTag({ name: "stillactive", message: "here" });
check("a tag remains active before disabling", C.hasCommand("/stillactive"), true);
enabled = false;
C.syncOne("CustomCommands");
check("a second disable clears both commands", [C.hasCommand("/stillactive"), C.hasCommand("/tags delete")], [false, false]);

done();
