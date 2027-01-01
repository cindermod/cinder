// Node test: what describe() (js/cinder.js) hands core/js.cpp's register_plugins has the types it
// reads, whatever a user plugin has in its place, and no plugin spoils the list for the others: a
// wrong one there used to end Discord at start, or leave it without any plugin.
// Run: node runtime/test/describe_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const logs = [], on = new Set(["Good", "Getter", "LateName", "LateAuthors"]);
const C = bootCinder({ now: () => 1000, log: (level, text) => logs.push(text), pluginEnabled: name => on.has(name) }, { allowErrors: /Getter|Late/ });
await bundle({ ts: `
import definePlugin from "@utils/types";
const loop: any = {}; loop.loop = loop;
globalThis.ran = [];
definePlugin({ name: "Odd", description: 5, authors: [{ name: 7 }, "Me", null], settings: { def: {
    a: { type: "text", description: { no: 1 } }, b: { type: 0, description: "fine" }, c: null, d: 5, e: { type: 99, description: "" } } } });
definePlugin({ name: "OneAuthor", description: "x", authors: "Me" });
definePlugin({ name: "Big", description: "Vencord has such plugins", authors: [], settings: { def: { id: { type: 2, description: "an id", default: 0n },
    pick: { type: 4, description: "", options: [{ label: "none", value: 0n, default: true }, { label: "one", value: 1 }] } } } });
definePlugin({ name: "Loop", description: "x", authors: [], settings: { def: { a: { type: 7, description: "d", default: loop } } } });
definePlugin({ name: "Cut", description: "cut \ud83d", authors: ["\ude00 too"], settings: { def: { a: { type: 0, description: "", default: "whole \ud83d\ude00, a path \\\\ud83d" } } } });
definePlugin({ name: "Getter", description: "x", get authors() { throw new Error("no"); }, enabledByDefault: true, start() { globalThis.ran.push("Getter"); }, stop() { globalThis.ran.push("Getter stop"); } });
globalThis.late = false;
definePlugin({ get name() { if (globalThis.late) throw new Error("no"); return "LateName"; }, description: "x", authors: [], start() { globalThis.ran.push("LateName"); },
    flux: { TEST() { globalThis.ran.push("LateName flux"); } } });
definePlugin({ name: "LateAuthors", description: "x", get authors() { if (globalThis.late) throw new Error("no"); return []; },
    start() { globalThis.ran.push("LateAuthors"); }, stop() { globalThis.ran.push("LateAuthors stop"); } });
definePlugin({ name: "Ids", description: "x", authors: [{ name: "Alice", id: 100000000000000001n }, { name: "Bob", id: "100000000000000002" }, { name: "Carol", id: 0n },
    { name: "Dave" }, "Eve", { name: "Frank", id: 18446744073709551615n }] });
definePlugin({ name: "NoIds", description: "x", authors: [{ name: "a", id: 0n }, { name: "b", id: "0" }, { name: "c", id: 0 }, { name: "d", id: null }, { name: "e", id: "" }] });
definePlugin({ name: "NotIds", description: "x", authors: [{ name: "a", id: 18446744073709551616n }, { name: "b", id: -100000000000000001n }, { name: "c", id: 1234n }, { name: "d", id: "@alice" },
    { name: "e", id: " 100000000000000001" }, { name: "f", id: { toString() { throw new Error("no"); } } }, { name: "g", id: Symbol("no") }, { name: "h", get id() { throw new Error("no"); } }, { name: "i", id: ["100000000000000001"] }] });
definePlugin({ name: "PlainNumber", description: "x", authors: [{ name: "Alice", id: 100000000000000001 }, { name: "Bob", id: 100000000000000002 }, { name: "Carol", id: "100000000000000003" }] });
definePlugin({ name: "Good", description: "good", authors: [{ name: "Me" }], start() { globalThis.ran.push("Good"); } });
` });

globalThis.late = true;
const text = C.describe(), list = JSON.parse(text), of = name => list.find(p => p.name === name);
check("every plugin is in the list", list.map(p => p.name), ["Odd", "OneAuthor", "Big", "Loop", "Cut", "Getter", "LateName", "LateAuthors", "Ids", "NoIds", "NotIds", "PlainNumber", "Good"]);
check("description and authors are text", [of("Odd").description, of("Odd").authors, of("OneAuthor").authors], ["5", ["7", "Me", "?"], ["Me"]]);
check("options: type a number that OptionType has or -1, description text, one that is nothing left out", of("Odd").options.map(o => [o.key, o.type, typeof o.description]), [["a", -1, "string"], ["b", 0, "string"], ["e", -1, "string"]]);
check("... which is said once for each, with the setting's name", (C.describe(), logs.map(l => /plugin Odd: its setting (\w) isn't shown/.exec(l)?.[1]).filter(Boolean)), ["a", "e"]);
check("a BigInt is text", [of("Big").options[0].default, of("Big").options[1].default, of("Big").options[1].options.map(o => o.value)], ["0", "0", ["0", 1]]);
check("a default that contains itself is nothing", of("Loop").options.map(o => [o.key, o.default]), [["a", null]]);
check("half an emoji becomes the sign for a broken character, a whole one and a backslash stay",
    [of("Cut").description, of("Cut").authors, of("Cut").options[0].default], ["cut \ufffd", ["\ufffd too"], "whole \u{1f600}, a path \\ud83d"]);
check("no half pair is left in the text the core parses", /(?<!\\)(?:\\\\)*\\ud[89a-f]/i.test(text), false);

// The authors' Discord ids (core/plugin_authors.h reads them), next to the names.
check("ids as in Vencord or as text, whole, each at its author's place", [of("Ids").authors, of("Ids").authorIds],
    [["Alice", "Bob", "Carol", "Dave", "Eve", "Frank"], ["100000000000000001", "100000000000000002", "", "", "", "18446744073709551615"]]);
check("no id at all: nothing extra", ["authorIds" in of("NoIds"), "authorIds" in of("Good"), "authorIds" in of("Odd")], [false, false, false]);
check("what isn't a Discord id is ignored, the plugin is described as usual", ["authorIds" in of("NotIds"), of("NotIds").description, of("NotIds").authors.length], [false, "x", 9]);
check("a plain number has lost digits: not used, the others are", of("PlainNumber").authorIds, ["", "", "100000000000000003"]);
C.describe();
const told = logs.filter(l => l.includes("plain number"));
check("... and said once, with the plugin and how to write it", [told.length, /plugin PlainNumber:.*id: 1234n.*id: "1234"/.test(told[0]), /Alice|Bob|\d{5}/.test(told[0])], [1, true, false]);

// Privacy and security notes: sentences, whatever is there.
await bundle({ ts: `
import definePlugin from "@utils/types";
definePlugin({ name: "Notes", description: "x", authors: [], privacy: [{ text: "Sends  it\\nthere.", contacts: ["example.com"] }, "Plain.", 5, null, {}], security: "no" });
definePlugin({ name: "BadNotes", description: "x", authors: [], get privacy() { throw new Error("no"); }, security: [{ text: "Kept." }] });
` });
{
    const said = name => (p => [p.privacy, p.security])(JSON.parse(C.describe()).find(p => p.name === name));
    check("notes are text, one line each, and what is none is left out", said("Notes"), [["Sends it there.", "Plain."], []]);
    check("notes that can't be read don't take the plugin down", said("BadNotes"), [[], ["Kept."]]);
    await bundle({ ts: `
import definePlugin from "@utils/types";
const odd = (list: any[], own: any) => Object.assign(list, own);
definePlugin({ name: "OwnMap", description: "x", authors: [], privacy: odd(["Real."], { map: () => ({ filter: () => [5] }) }),
    security: odd(["Real."], { map: () => ({ filter: () => ({ a: 1 }) }), [Symbol.iterator]: () => { throw new Error("no"); } }) });
definePlugin({ name: "TooMuch", description: "x", authors: [], privacy: Array.from({ length: 20000 }, (_, i) => "Note " + i), security: ["x".repeat(1e6)] });
definePlugin({ name: "Unseen", description: "x", authors: [], privacy: ["\\u200b\\u200b", "\\u3164", "Seen."], security: new Proxy([], { get: (t: any, k) => k === "length" ? 1e6 : t[k] }) });
` });
    check("the list's own map() has no say", said("OwnMap"), [["Real."], ["Real."]]);
    check("five notes at most", said("TooMuch")[0], [0, 1, 2, 3, 4].map(i => "Note " + i));
    check("... of 140 characters", [said("TooMuch")[1][0].length, said("TooMuch")[1][0].endsWith("x...")], [140, true]);
    check("invisible text is none, and a made-up length ends nothing", said("Unseen"), [["Seen."], []]);
    check("a plugin that comes with Cinder gets none of its own", said("Good"), [[], []]);
}

// One that can't be described: its switch is there, but it isn't started, as its hooks aren't known.
check("it is listed with its switch", [of("Getter").enabledByDefault, of("Getter").hidden, of("Getter").gateway, /can't read/.test(of("Getter").description)], [true, false, [], true]);
check("and named in the log", logs.some(l => l.includes("Getter: can't be described")), true);
for (const p of list) C.syncOne(p.name);
check("neither its start() nor its stop() runs, the others start", globalThis.ran, ["LateName", "Good"]);
check("a name that can't be read any more is the one it was registered with", [of("LateName").description, of("LateAuthors").authors], ["x", []]);
C.flux("TEST", '{"t":"TEST","d":{}}');
check("... also when an event comes in", globalThis.ran, ["LateName", "Good", "LateName flux"]);
globalThis.late = false;
C.describe(); C.syncOne("LateAuthors");
check("one that can be read again starts", globalThis.ran.slice(3), ["LateAuthors"]);
globalThis.late = true;
C.describe(); C.syncOne("LateAuthors");
check("one that runs already goes on", globalThis.ran.slice(4), []);
on.delete("LateAuthors"); C.syncOne("LateAuthors"); C.syncOne("LateAuthors");
check("... until it is switched off", globalThis.ran.slice(4), ["LateAuthors stop"]);
let refused = "";
try { await bundle({ ts: `import definePlugin from "@utils/types"; definePlugin({ name: "Half \\ud83d", description: "x" });` }); } catch (e) { refused = e.message; }
check("a name with half an emoji is refused: its switch would do nothing", [/half an emoji/.test(refused), JSON.parse(C.describe()).length], [true, 18]);
for (const [what, name] of [["a NUL", "Odd\\0"], ["a line break", "Odd\\n"], ["a C1 sign", "Odd\\x85"], ["nothing", ""]]) {
    refused = "";
    try { await bundle({ ts: `import definePlugin from "@utils/types"; definePlugin({ name: "${name}", description: "x" });` }); } catch (e) { refused = e.message; }
    check(`a name with ${what} in it is refused`, [/control character/.test(refused), JSON.parse(C.describe()).length], [true, 18]);
}

// A setting's own name and what its empty field says (Vencord's displayName and placeholder).
await bundle({ ts: `
import definePlugin from "@utils/types";
definePlugin({ name: "Named", description: "x", authors: [], settings: { def: {
    idList: { type: 0, description: "ids", displayName: "ID  List", placeholder: "1234" }, plain: { type: 0, description: "" },
    odd: { type: 0, description: "", displayName: { no: 1 }, placeholder: 5 }, blank: { type: 3, description: "", displayName: " " } } } });
` });
check("a setting's own name and placeholder are passed on, only as text", JSON.parse(C.describe()).find(p => p.name === "Named").options.map(o => [o.key, o.title, o.placeholder]),
    [["idList", "ID List", "1234"], ["plain", null, null], ["odd", null, null], ["blank", null, null]].map(r => r.map(v => v ?? undefined)));

// Last, as every definition after beginUser() counts as a user's.
C.beginUser();
await bundle({ ts: `import definePlugin from "@utils/types"; definePlugin({ name: "Theirs", description: "x", authors: [{ name: "Alice", id: 100000000000000001n }] });` });
check("a user plugin's ids are kept too", JSON.parse(C.endUser()).map(p => [p.name, p.authorIds]), [["Theirs", ["100000000000000001"]]]);
done();
