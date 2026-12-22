// Gateway handlers: one that fails leaves nothing behind for the next one, and never uncovers the account token.
import { bootCinder, check, done, ok } from "./harness.mjs";

const TOKEN = "the-real-token";
function run(type, frame, ...handlers) {
    const C = bootCinder({ now: () => 1000, pluginEnabled: () => true }, { allowErrors: /^P\d gateway |object Object/ }), seen = [];
    handlers.forEach((h, i) => C.definePlugin({ name: `P${i}`, description: "", authors: [], required: true, [type.startsWith("send:") ? "gatewaySend" : "gateway"]: { [type.replace("send:", "")]: d => { try { seen.push(structuredClone(d)); } catch { seen.push(null); } return h(d); } } }));
    C.sync();
    const text = JSON.stringify(frame), out = C.intercept(type.replace("IDENTIFY", "2").replace("RESUME", "6"), text);
    return { out: out && out !== "DROP" ? JSON.parse(out).d : out, seen };
}
const fails = d => { d.content = "half"; d.list?.push(2); delete d.id; throw Error("x"); }, sees = () => { };
const own = { id: "1", content: "own", list: [1] }, frame = { op: 0, t: "MESSAGE_CREATE", d: own };

{   // ---- what comes in ----
    let r = run("MESSAGE_CREATE", frame, fails, sees);
    check("the next one sees Discord's own, and Phoenix keeps its frame", [r.seen[1], r.out], [own, ""]);
    r = run("MESSAGE_CREATE", frame, d => ({ ...d, content: "good" }), fails, sees);
    check("what one before it made stays", [r.seen[2], r.out], [{ ...own, content: "good" }, { ...own, content: "good" }]);
    r = run("MESSAGE_CREATE", frame, d => { d.content = "good"; return d; }, fails);
    check("also when that one changed it in place, and the last one fails", r.out, { ...own, content: "good" });
    r = run("MESSAGE_CREATE", frame, d => { d.self = d; return d; }, sees);
    check("one that makes something that can't be sent", [r.seen[1], r.out], [own, ""]);
    r = run("MESSAGE_CREATE", frame, fails, () => false);
    check("one after it can still drop the event", r.out, "DROP");
    r = run("MESSAGE_CREATE", frame, d => ({ ...d, content: "a" }), d => ({ ...d, content: d.content + "b" }));
    check("without a failure as before", r.out, { ...own, content: "ab" });
    r = run("MESSAGE_CREATE", frame, sees, sees);
    check("nothing changed", r.out, "");
}
{   // ---- a big frame isn't copied each time: a failure there gives back Discord's own ----
    const big = { ...frame, d: { ...own, fill: "x".repeat(1 << 19) } };
    const r = run("MESSAGE_CREATE", big, d => ({ ...d, content: "good" }), fails, sees);
    check("the original, for the next one and for Phoenix", [r.seen[2].content, r.seen[2].id, r.out], ["own", "1", ""]);
    check("without a failure it is changed", run("MESSAGE_CREATE", big, d => ({ ...d, content: "good" }), sees).out.content, "good");
    check("one after the failure still counts", run("MESSAGE_CREATE", big, fails, d => ({ ...d, content: "late" })).out.content, "late");
}
{   // ---- an answer that can't be sent, at every place: as if that one had failed ----
    const bad = {
        "a circle": d => { d.self = d; return d; }, "a BigInt": d => ({ ...d, n: 1n }), "a function": () => () => { }, "a symbol": () => Symbol("x"),
        "something that hides itself": () => ({ toJSON() { return undefined; } }), "something that throws as text": () => ({ toJSON() { throw Error("x"); } }),
        "in place, with a good one before it": d => { d.n = 1n; },
    };
    const add = c => d => ({ ...d, content: d.content + c }), big = { ...frame, s: 7, d: { ...own, fill: "x".repeat(1 << 19) } };
    const wrong = [];
    for (const [what, f] of Object.entries(bad)) for (const [size, sent] of [["small", { ...frame, s: 7 }], ["big", big]]) for (let n = 1; n <= 3; n++) for (let at = 0; at < n; at++) {
        if (what === "a circle" && size === "big") continue;   // Node 25.9 crashes on its own there: JSON.parse, a circle, JSON.stringify
        const place = what.startsWith("in place");
        const others = Array.from({ length: n }, (_, i) => add(String(i))), list = others.map((g, i) => i === at ? f : g);
        let r;
        try { r = run("MESSAGE_CREATE", sent, ...list); } catch (e) { wrong.push(`${what}, ${at + 1} of ${n}, ${size}: threw ${e.message}`); continue; }
        // Small: all the others count. Big: only an answer after the bad one, or none when it was the last.
        const others_ = others.map((_, i) => i).filter(i => i !== at), left = size === "small" ? others_ : others_.filter(i => i > at);
        // Big, or in place: it is only noticed at the end, or by the next one's answer.
        const want = left.map(i => sent.d.content + left.filter(j => j <= i).join("")).at(-1);
        const got = r.out === "" ? undefined : r.out?.content, clean = r.out === "" || !("self" in r.out) && !("n" in r.out);
        const fine = size === "small" && !place ? got === want : r.out === "" || r.out && typeof r.out === "object" && r.out.id === "1";
        if (!clean || !fine) wrong.push(`${what}, ${at + 1} of ${n}, ${size}: ${JSON.stringify(r.out)?.slice(0, 80)}, wanted ${want}`);
    }
    check("never thrown, never dropped, and the others still count", wrong, []);
    check("the only one: Phoenix keeps its frame", [run("MESSAGE_CREATE", frame, bad["a circle"]).out, run("MESSAGE_CREATE", big, bad["a BigInt"]).out], ["", ""]);
    const C = bootCinder({ now: () => 1000, pluginEnabled: () => true });
    C.definePlugin({ name: "P", description: "", authors: [], required: true, gateway: { MESSAGE_CREATE: d => ({ ...d, content: "new" }) } });
    C.sync();
    check("the rest of the frame stays as it was, in its order", C.intercept("MESSAGE_CREATE", '{"t":"MESSAGE_CREATE","s":3,"op":0,"d":{"content":"old","a":1},"more":[1]}'), '{"t":"MESSAGE_CREATE","s":3,"op":0,"d":{"content":"new","a":1},"more":[1]}');
}
{   // ---- what goes out: no handler ever sees the token, whatever the ones before it did ----
    // Everything a handler can reach: every value at any depth, also what isn't enumerable, and the names.
    const reach = (value, seen = new Set()) => {
        if (typeof value === "string") return [value];
        if (value === null || typeof value !== "object" || seen.has(value)) return [];
        seen.add(value);
        return Reflect.ownKeys(value).flatMap(k => [String(k), ...reach(Reflect.getOwnPropertyDescriptor(value, k).value, seen)]);
    };
    const before = {
        "does nothing": () => { }, "changes it": d => ({ ...d, content: "good" }), "changes it in place": d => { d.content = "good"; return d; },
        "fails": fails, "fails after taking the token field away": d => { delete d.token; throw Error("x"); },
        "makes something that can't be sent": d => { d.self = d; return d; }, "gives something of its own that can't be sent": () => ({ big: 1n }),
        "gives a number": () => 5, "gives null": () => null, "gives false": () => false, "gives a text": () => "x", "gives a list": () => [1], "gives a function": () => () => { },
        "gives an object without the token": () => ({ content: "new" }), "throws the payload": d => { throw d; },
    };
    const names = Object.keys(before), sizes = { "": "", " (big)": "y".repeat(1 << 19) };
    let runs = 0, wrong = [];
    for (const [op, type] of [[2, "send:IDENTIFY"], [6, "send:RESUME"]]) for (const [size, fill] of Object.entries(sizes)) for (const a of names) for (const b of size ? ["fails"] : names) {
        const args = [], look = f => function (...all) { args.push(...all.flatMap(x => reach(x))); return f(...all); };
        const text = { op, d: { token: TOKEN, content: "own", properties: { os: "x" }, fill } };
        const r = run(type, text, look(before[a]), look(before[b]), look(() => { }), look(d => ({ ...d, last: 1 })));
        runs++;
        if (args.some(x => x.includes(TOKEN)) || !args.includes("[token hidden by Cinder]") || r.out?.token !== TOKEN || r.out.last !== 1) wrong.push(`${type} ${a}, ${b}${size}`);
    }
    check(`${runs} pairs of handlers: the token is in nothing they get, and still goes out`, wrong, []);
    const r = run("send:IDENTIFY", { op: 2, d: { token: TOKEN, content: "own" } }, fails);
    check("changed by nobody: Phoenix sends its own frame", r.out, "");
}
done();
