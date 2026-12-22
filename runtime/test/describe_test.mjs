// Node test: what describe() (js/cinder.js) hands core/js.cpp's register_plugins has the types it
// reads, whatever a user plugin has in its place, and no plugin spoils the list for the others: a
// wrong one there used to end Discord at start, or leave it without any plugin.
// Run: node runtime/test/describe_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const logs = [], on = new Set(["Good", "Getter"]);
const C = bootCinder({ now: () => 1000, log: (level, text) => logs.push(text), pluginEnabled: name => on.has(name) }, { allowErrors: /Getter/ });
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
definePlugin({ name: "Getter", description: "x", get authors() { throw new Error("no"); }, enabledByDefault: true, start() { globalThis.ran.push("Getter"); } });
definePlugin({ name: "Good", description: "good", authors: [{ name: "Me" }], start() { globalThis.ran.push("Good"); } });
` });

const text = C.describe(), list = JSON.parse(text), of = name => list.find(p => p.name === name);
check("every plugin is in the list", list.map(p => p.name), ["Odd", "OneAuthor", "Big", "Loop", "Cut", "Getter", "Good"]);
check("description and authors are text", [of("Odd").description, of("Odd").authors, of("OneAuthor").authors], ["5", ["7", "Me", "?"], ["Me"]]);
check("options: type a number, description text, one that is nothing left out", of("Odd").options.map(o => [o.key, o.type, typeof o.description]), [["a", -1, "string"], ["b", 0, "string"]]);
check("a BigInt is text", [of("Big").options[0].default, of("Big").options[1].default, of("Big").options[1].options.map(o => o.value)], ["0", "0", ["0", 1]]);
check("a default that contains itself is nothing", of("Loop").options.map(o => [o.key, o.default]), [["a", null]]);
check("half an emoji becomes the sign for a broken character, a whole one and a backslash stay",
    [of("Cut").description, of("Cut").authors, of("Cut").options[0].default], ["cut \ufffd", ["\ufffd too"], "whole \u{1f600}, a path \\ud83d"]);
check("no half pair is left in the text the core parses", /(?<!\\)(?:\\\\)*\\ud[89a-f]/i.test(text), false);

// One that can't be described: its switch is there, but it isn't started, as its hooks aren't known.
check("it is listed with its switch", [of("Getter").enabledByDefault, of("Getter").hidden, of("Getter").gateway, /can't read/.test(of("Getter").description)], [true, false, [], true]);
check("and named in the log", logs.some(l => l.includes("Getter: can't be described")), true);
for (const p of list) C.syncOne(p.name);
check("it isn't started, the others are", globalThis.ran, ["Good"]);
let refused = "";
try { await bundle({ ts: `import definePlugin from "@utils/types"; definePlugin({ name: "Half \\ud83d", description: "x" });` }); } catch (e) { refused = e.message; }
check("a name with half an emoji is refused: its switch would do nothing", [/half an emoji/.test(refused), JSON.parse(C.describe()).length], [true, 7]);
done();
