// Node test: a gateway handler that says what it changed in a big event (onlyChanged of @api/Gateway). The desktop core then gets
// only those places from __cinder.interceptParts and puts them into Discord's text (core/json_parts.h), other hosts and small
// events get the whole text.
// Run: node runtime/test/gateway_parts_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const C = bootCinder({ pluginEnabled: () => true, dataLoad: () => "{}" }, { allowErrors: /gateway BIG: (Type)?Error/ });
const handlers = globalThis.handlers = {};
await bundle([{ ts: `
    import { onlyChanged } from "@api/Gateway";
    import definePlugin from "@utils/types";
    handlers.onlyChanged = onlyChanged;
    for (const name of ["One", "Two"]) definePlugin({ name, description: "d", authors: [], gateway: { BIG(d) { return handlers[name]?.(d); } } });
` }]);
C.sync();
const { onlyChanged } = handlers;
const frame = long => JSON.stringify({ op: 0, t: "BIG", d: { long: "x".repeat(long), user: { id: "1", name: "Alice" }, list: [{ a: 1 }, { a: 2 }] } });
const ask = (One, Two, long = 1 << 20, how = "interceptParts") => {
    Object.assign(handlers, { One, Two });
    const got = C[how]("BIG", frame(long));
    return got.startsWith("PARTS") ? JSON.parse(got.slice(5)) : got && { ...JSON.parse(got).d, long: "" };
};
const name = d => { d.user.name = "Bob"; return onlyChanged([["user"]]); };
const second = d => { d.list[1].a = 5; return onlyChanged([["list", 1, "a"]]); };
const whole = { long: "", user: { id: "1", name: "Bob" }, list: [{ a: 1 }, { a: 5 }] };

check("a big event: only the places that changed", ask(name, second), [["d", "user"], { id: "1", name: "Bob" }, ["d", "list", 1, "a"], 5]);
check("a place named twice: once, as it is at the end", ask(name, d => { d.user.id = "2"; return onlyChanged([["user"]]); }), [["d", "user"], { id: "2", name: "Bob" }]);
check("a small event: the whole text", ask(name, second, 5), whole);
check("a host that puts nothing in: the whole text", ask(name, second, 1 << 20, "intercept"), whole);
check("another plugin gives back everything: the whole text, with both", ask(name, d => ({ ...d, list: [] })), { ...whole, list: [] });
check("...in the other order too", ask(d => ({ ...d, list: [] }), name), { ...whole, list: [] });
check("a place that isn't there: the whole text", ask(name, () => onlyChanged([["nothing", 1]])), { ...whole, list: [{ a: 1 }, { a: 2 }] });
// (the core finds a place that a plugin added nowhere in Discord's text, and asks for the whole one)
let runs = 0;
const add = d => { runs++; d.list.push({ a: 9 }); d.added = 1; return onlyChanged([["list", 2], ["added"]]); };
check("a new member and a new entry are named", ask(name, add), [["d", "user"], { id: "1", name: "Bob" }, ["d", "list", 2], { a: 9 }, ["d", "added"], 1]);
const all = JSON.parse(C.partsDone(""));
check("...not to be put in: the whole text with everybody's changes", [all.t, { ...all.d, long: "" }], ["BIG", { ...whole, list: [{ a: 1 }, { a: 2 }, { a: 9 }], added: 1 }]);
check("...without asking the plugins again, and once", [runs, C.partsDone("")], [1, ""]);
check("...nor when the places were put in", [ask(name, add).length, C.partsDone("1"), C.partsDone("")], [6, "", ""]);
ask(name, add);
check("...nor after the next event", [ask(undefined, undefined, 5), C.partsDone("")], ["", ""]);
check("no place at all: the whole text", ask(d => { d.list = []; return onlyChanged([]); }), { ...whole, user: { id: "1", name: "Alice" }, list: [] });
check("the one before failed: only what came after", ask(d => { d.list = 3; throw new Error("boom"); }, name), [["d", "user"], { id: "1", name: "Bob" }]);
check("the one after failed: as it came", ask(name, () => { throw new Error("boom"); }), "");
check("a place that has no text: as it came", ask(d => { d.user.name = 5n; return onlyChanged([["user"]]); }), "");
done();
