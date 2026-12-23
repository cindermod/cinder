// A big gateway event comes to `gateway` handlers in parts (core/frame_parts.h): a member that no handler
// looks at is never parsed, and only what changed goes back. The event Phoenix gets then says the same as
// when it had come as a whole. Run: node test/gateway_parts_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

let held = null, parsed = [];
const C = bootCinder({
    pluginEnabled: () => true,
    frameHeld: () => ({ of: held }),
    framePart: ({ of }, i) => { parsed.push(of.names[i]); return of.texts[i]; },
}, { allowErrors: /gateway READY/ });
const { addGatewayInterceptor } = await bundle("@api/Gateway");

const event = () => ({ t: "READY", s: 1, op: 0, d: {
    v: 9, user: { id: "1", premium_type: 0 }, guilds: [{ id: "10", name: "a" }], users: [{ id: "2" }], last: null } });
const BIG = ["guilds", "users"];
// What core/js.cpp does with an event, and with the answer: Phoenix's event.
function parts(e) {
    held = { names: BIG, texts: BIG.map(k => JSON.stringify(e.d[k])) };
    parsed = [];
    const small = { ...e, d: { ...e.d, ...Object.fromEntries(BIG.map(k => [k, 0])) } };
    const out = C.intercept("READY", JSON.stringify(small), JSON.stringify(BIG));
    if (out === "" || out === "DROP") return out || e;
    if (!out.startsWith("PARTS")) return JSON.parse(out);
    const nl = out.indexOf("\n"), d = { ...e.d, ...JSON.parse(out.slice(nl + 1)) };
    for (const k of JSON.parse(out.slice(5, nl))) delete d[k];
    return { ...e, d, changed: Object.keys(JSON.parse(out.slice(nl + 1))) };
}
const whole = e => { const out = C.intercept("READY", JSON.stringify(e)); return out === "" ? e : out === "DROP" ? out : JSON.parse(out); };
const sorted = v => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x);
// handlers: one after the other. changed: the members that went back; read: the big ones that were parsed.
function run(name, handlers, changed, read) {
    const off = handlers.map(fn => addGatewayInterceptor("READY", fn));
    const r = parts(event()), did = parsed;
    const { changed: went, ...got } = r === "DROP" ? { dropped: r } : r, want = whole(event());
    check(name, got, want === "DROP" ? { dropped: want } : want, v => sorted(v));
    check("... sent back", went ?? [], changed);
    check("... parsed", did, read);
    for (const f of off) f();
}

run("one field", [d => { d.user.premium_type = 2; return d; }], ["user"], []);
run("nothing", [() => { }], [], []);
run("answered, but the same", [d => d], [], []);
run("a big one read, not changed", [d => { d.guilds.length; }], [], ["guilds"]);
run("a big one changed", [d => { d.guilds.push({ id: "11" }); return d; }], ["guilds"], ["guilds"]);
run("a big one replaced without a look at it", [d => { d.users = []; return d; }], ["users"], []);
run("gone, new and undefined", [d => { delete d.v; delete d.guilds; d.x = 1; d.last = undefined; return d; }], ["x"], []);
run("one after the other: the second sees what the first did", [d => { d.user.a = d.users.length; }, d => { d.user.b = d.user.a + d.users.length; return d; }], ["user", "users"], ["users"]);   // (one that was read goes back too)
run("another object: a whole event", [d => ({ ...d, v: 10 })], [], ["guilds", "users"]);
run("... and another handler after it", [d => ({ ...d, v: 10 }), d => { d.guilds.pop(); return d; }], [], ["guilds", "users"]);
run("one that writes itself as something else", [d => { d.toJSON = () => ({ v: 1 }); return d; }], [], []);
run("dropped", [() => null], [], []);
run("a failing one: its changes go", [d => { d.user.premium_type = 3; d.guilds.pop(); throw new Error("x"); }, d => { d.v = 10; return d; }], ["v"], ["guilds"]);
run("an answer that can't be sent", [d => { d.v = d; return d; }], [], []);

// Kept by a handler that looks at it later.
let later;
const off = addGatewayInterceptor("READY", d => { later = d; });
parts(event());
off();
check("a payload that a handler kept can be read later", [later.guilds, Object.keys(later)], [event().d.guilds, Object.keys(event().d)]);
check("... each member once", [later.guilds === later.guilds, parsed], [true, ["guilds"]]);
done();
