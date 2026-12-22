// Node test: what describe() (js/cinder.js) hands core/js.cpp's register_plugins has the types it
// reads, whatever a user plugin has in its place; a wrong one there used to end Discord at start.
// Run: node runtime/test/describe_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const logs = [];
const C = bootCinder({ now: () => 1000, log: (level, text) => logs.push(text) }, { allowErrors: /Broken/ });
await bundle({ ts: `
import definePlugin from "@utils/types";
definePlugin({ name: "Odd", description: 5, authors: [{ name: 7 }, "Me", null], settings: { def: {
    a: { type: "text", description: { no: 1 } }, b: { type: 0, description: "fine" } } } });
definePlugin({ name: "Broken", description: "x", settings: { def: { a: null } } });
definePlugin({ name: "Good", description: "good", authors: [{ name: "Me" }] });
` });

const list = JSON.parse(C.describe() || "[]");
const odd = list.find(p => p.name === "Odd");
check("a plugin that can't be described is left out, the others are there", list.map(p => p.name), ["Odd", "Good"]);
check("description and authors are text", [odd?.description, odd?.authors], ["5", ["7", "Me", "?"]]);
check("options: type a number, description text", odd?.options.map(o => [o.type, typeof o.description]), [[-1, "string"], [0, "string"]]);
check("the one left out is named in the log", logs.some(l => l.includes("Broken: can't be described")), true);
done();
