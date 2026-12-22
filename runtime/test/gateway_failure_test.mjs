// Gateway handlers: one that fails leaves nothing behind for the next one, and never uncovers the account token.
import { bootCinder, check, done, ok } from "./harness.mjs";

const TOKEN = "the-real-token";
function run(type, frame, ...handlers) {
    const C = bootCinder({ now: () => 1000, pluginEnabled: () => true }, { allowErrors: /^P\d gateway / }), seen = [];
    handlers.forEach((h, i) => C.definePlugin({ name: `P${i}`, description: "", authors: [], required: true, [type.startsWith("send:") ? "gatewaySend" : "gateway"]: { [type.replace("send:", "")]: d => { seen.push(structuredClone(d)); return h(d); } } }));
    C.sync();
    const text = JSON.stringify(frame), out = C.intercept(type.replace("IDENTIFY", "2"), text);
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
{   // ---- what goes out: no handler ever sees the token ----
    const identify = { op: 2, d: { token: TOKEN, content: "own" } };
    const loops = d => { d.self = d; return d; };
    for (const [what, bad] of [["fails", fails], ["makes something that can't be sent", loops]]) for (const [before, first] of [["alone", sees], ["after a change", d => ({ ...d, content: "good" })], ["after a number", () => 5]]) {
        const r = run("send:IDENTIFY", identify, first, bad, sees, d => ({ ...d, last: 1 }));
        ok(`one that ${what}, ${before}: hidden from everyone`, r.seen.length === 4 && !JSON.stringify(r.seen).includes(TOKEN), JSON.stringify(r.seen));
        check(`one that ${what}, ${before}: and still sent`, [r.out.token, r.out.last], [TOKEN, 1]);
    }
}
done();
