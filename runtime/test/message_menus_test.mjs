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
done();
