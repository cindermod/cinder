// The message menu asks every plugin in one call (__cinder.messageMenus, asked by core/js.cpp), and only the ones that
// run and have something for that menu. Run: node test/message_menus_test.mjs
import vm from "node:vm";
import { bootCinder, check, done } from "./harness.mjs";

const on = new Set(["First", "Quiet", "Slow", "Broken", "Last"]);
const C = bootCinder({ now: () => 1000, pluginEnabled: name => on.has(name) }, { allowErrors: /Broken context menu/ });
globalThis.cinderTest = C;
let looked = 0, slow = false;
const asked = [];
C.findMessage = id => { looked++; return { id, channel_id: "2", content: "known" }; };
const plugin = (name, message) => C.definePlugin({ name, description: "", authors: [], start() { }, ...(message && { contextMenus: { message } }) });
const item = (id, message) => C.h("MenuItem", { id, label: message.content, action: () => asked.push(`${id} clicked`) });
plugin("First", (children, { message }) => { asked.push("First"); children.push(item("first", message)); });
plugin("Quiet");
plugin("Off", (children, { message }) => { asked.push("Off"); children.push(item("off", message)); });
plugin("Slow", (children, { message }) => { asked.push("Slow"); while (slow); children.push(item("slow", message)); });
plugin("Broken", () => { asked.push("Broken"); throw Error("made up"); });
plugin("Last", (children, { message }) => { asked.push("Last"); children.push(item("last", message)); children[3].props.children = children[3].props.children.filter(c => c.props.id !== "delete"); });
C.sync();

const text = m => JSON.stringify({ id: "5", ...m });
const items = answer => JSON.parse(answer).filter(p => p.add.length || p.hide.length).map(p => [p.plugin, p.add.map(i => i.label), p.hide]);
const parse = JSON.parse;
let parsed = 0;
JSON.parse = (...a) => { parsed++; return parse(...a); };
const answer = C.messageMenus(text({ content: "hi", channel_id: "2" }));
JSON.parse = parse;
check("every plugin that is on, in their order", asked.splice(0), ["First", "Slow", "Broken", "Last"]);
check("with its items and what it hides", items(answer), [["First", ["hi"], []], ["Slow", ["hi"], []], ["Last", ["hi"], ["delete"]]]);
check("the message is read once for all of them", [parsed, looked], [1, 0]);
check("each as when asked alone", ["First", "Slow", "Last"].map(p => JSON.stringify({ plugin: p, ...JSON.parse(C.messageMenu(p, text({ content: "hi", channel_id: "2" }))) })),
    JSON.parse(answer).filter(p => p.plugin !== "Broken").map(p => JSON.stringify(p)));
asked.length = 0;
C.menuAction("Last", "last");
check("a click runs its action", asked.splice(0), ["last clicked"]);

check("a message that only the stores know is looked up once", [items(C.messageMenus(text())).map(p => p[1][0]), looked], [["known", "known", "known"], 1]);
asked.length = 0;

// A plugin that is off costs nothing, also when it is asked alone.
looked = 0;
check("one that is off isn't asked", [C.messageMenu("Off", text()), C.messageMenu("Quiet", text()), looked, asked], [null, null, 0, []]);
on.clear();
C.sync();
check("with none on, the message isn't looked at", [C.messageMenus(text()), C.messageMenus("no JSON"), looked], ["[]", "[]", 0]);
for (const name of ["First", "Slow", "Last"]) on.add(name);
C.sync();

// The time budget ends a call where no catch sees it (vm's timeout does the same).
slow = true;
let cut = false;
try { vm.runInThisContext(`cinderTest.messageMenus(${JSON.stringify(text({ content: "hi" }))})`, { timeout: 200 }); }
catch (e) { cut = e.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"; }
C.afterInterrupt();
check("a plugin that takes too long is cut off, the others keep their items", [cut, items(C.messageMenusRest(text({ content: "hi" }))).map(p => p[0])], [true, ["First", "Last"]]);
check("each was asked once", asked, ["First", "Slow", "Last"]);
check("nothing is left to go on with", C.messageMenusRest(text()), null);

// The menu is built again and again while it is open. Only the newest one's clicks count, and each entry's click is its own,
// also when two plugins use the same id.
for (const name of ["First", "Slow", "Last"]) on.delete(name);
for (const name of ["Left", "Right"]) {
    on.add(name);
    plugin(name, (children, { message }) => { children.push(C.h("MenuItem", { id: "same", label: name, freshMessageAction: true, action: () => asked.push(`${name} on ${message.id}`) })); });
}
C.sync();
const open = id => JSON.parse(C.messageMenus(JSON.stringify({ id, channel_id: "2", content: "hi" }))).map(p => ({ plugin: p.plugin, ...p.add[0] }));
const press = menu => { for (const row of menu) C.menuAction(row.plugin, row.id); return asked.splice(0); };
asked.length = 0;
const builds = Array.from({ length: 6 }, () => open("5"));
check("the id that Discord gets stays the same", builds.map(b => b.map(i => i.shown).join()), Array(6).fill("same,same"));
check("a click from an older build does nothing", builds.slice(0, -1).flatMap(press), []);
check("one from the newest build runs, each plugin's its own", press(builds.at(-1)), ["Left on 5", "Right on 5"]);
const other = open("6");
check("after the menu of another message, the first one's clicks do nothing", builds.flatMap(press), []);
check("and the other's are for that message", press(other), ["Left on 6", "Right on 6"]);
done();
