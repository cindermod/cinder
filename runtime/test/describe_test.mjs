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
    a: { type: "text", description: { no: 1 } }, b: { type: 0, description: "fine" }, c: null, d: 5 } } });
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
definePlugin({ name: "Good", description: "good", authors: [{ name: "Me" }], start() { globalThis.ran.push("Good"); } });
` });

globalThis.late = true;
const text = C.describe(), list = JSON.parse(text), of = name => list.find(p => p.name === name);
check("every plugin is in the list", list.map(p => p.name), ["Odd", "OneAuthor", "Big", "Loop", "Cut", "Getter", "LateName", "LateAuthors", "Good"]);
check("description and authors are text", [of("Odd").description, of("Odd").authors, of("OneAuthor").authors], ["5", ["7", "Me", "?"], ["Me"]]);
check("options: type a number, description text, one that is nothing left out", of("Odd").options.map(o => [o.key, o.type, typeof o.description]), [["a", -1, "string"], ["b", 0, "string"]]);
check("a BigInt is text", [of("Big").options[0].default, of("Big").options[1].default, of("Big").options[1].options.map(o => o.value)], ["0", "0", ["0", 1]]);
check("a default that contains itself is nothing", of("Loop").options.map(o => [o.key, o.default]), [["a", null]]);
check("half an emoji becomes the sign for a broken character, a whole one and a backslash stay",
    [of("Cut").description, of("Cut").authors, of("Cut").options[0].default], ["cut \ufffd", ["\ufffd too"], "whole \u{1f600}, a path \\ud83d"]);
check("no half pair is left in the text the core parses", /(?<!\\)(?:\\\\)*\\ud[89a-f]/i.test(text), false);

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
check("a name with half an emoji is refused: its switch would do nothing", [/half an emoji/.test(refused), JSON.parse(C.describe()).length], [true, 14]);
for (const [what, name] of [["a NUL", "Odd\\0"], ["a line break", "Odd\\n"], ["a C1 sign", "Odd\\x85"], ["nothing", ""]]) {
    refused = "";
    try { await bundle({ ts: `import definePlugin from "@utils/types"; definePlugin({ name: "${name}", description: "x" });` }); } catch (e) { refused = e.message; }
    check(`a name with ${what} in it is refused`, [/control character/.test(refused), JSON.parse(C.describe()).length], [true, 14]);
}
done();
