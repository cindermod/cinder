// Node test: protecting plugins (definePlugin({ protects })) against every order of events, picked at
// random (with a fixed seed, so a failure can be run again). Handlers and listeners answer at once or
// later, finish, fail, cancel or never answer; plugins are switched off and on while they work; the
// time runs out. Messages are sent and edited.
// On a host that answers later (a phone), the rule, checked when the answer comes:
// - never out without a protecting plugin that is on: each one that was on when the message was
//   sent and is on now has its change in what goes out, and that change comes from a start of the
//   plugin that was current when it finished (work from before it was switched off counts for
//   nothing);
// - never held for one that is off: the message is cancelled only by a plugin that cancelled it in
//   its current start, or for a protecting plugin that is on and hasn't finished in its current
//   start, and only such a one is named;
// - exactly one answer, also when everything left answers afterwards.
// Ordinary plugins' changes that go out are checked the same way (from a current start).
// One exception, by design: a plugin that was off when the message was sent isn't owed to it, also
// when it is switched on before the answer (it was not on for this message); it is asked only if
// its turn hasn't passed yet. It is switched on and off at random all the same: its changes must
// never go out from a start that wasn't current, and it is named only while it is on and unfinished.
// On the desktop core (it waits inside the request and can't cancel), the same mix without the time
// limit: an off plugin's change never goes out, an off plugin is never named in the log, and each
// protecting plugin that is on has its change in what goes out, or is logged as having failed.
// Run: node runtime/test/guardorder_test.mjs [runs] [seed] (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const RUNS = +(process.argv[2] ?? 3000), SEED = +(process.argv[3] ?? 268);
const SEND = "req:POST /channels/:id/messages", EDIT = "req:PATCH /channels/:id/messages/:id";
const PHONE = { "message.send": "yes", "http.request": "yes", "http.response": "yes", "toast": "yes" };
const settled = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

// mulberry32
let seed = SEED >>> 0;
const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const pick = list => list[Math.floor(rnd() * list.length)];

// The test plugins, the same for both hosts. G.call(name, st, apply) decides how each call ends:
// at once, or later through a gate (phone) / a thenable (desktop). starts[name]: the plugin's current
// start; legit[name]: the starts in which it finished while that start was current and it was on.
const G = { starts: {}, legit: {}, cancelled: false };
globalThis.go = G;
const PLUGINS = `
    import definePlugin from "@utils/types";
    const G = globalThis.go;
    const begun = name => { G.starts[name] = (G.starts[name] ?? 0) + 1; };
    const listener = (name, mark, protects) => {
        const fn = (_, m) => G.call(name, G.starts[name], cancel => { if (cancel) return { cancel: true }; m.content += " " + mark + G.starts[name]; });
        return definePlugin({ name, description: "d", authors: [], protects, start() { begun(name); },
            onBeforeMessageSend: fn, onBeforeMessageEdit: (c, id, m) => fn(c, m) });
    };
    const raw = (name, mark, protects) => {
        const fn = body => { const st = G.starts[name]; return G.call(name, st, cancel => cancel ? globalThis.__cinder.CANCEL : { ...body, content: body.content + " " + mark + st }); };
        return definePlugin({ name, description: "d", authors: [], protects, start() { begun(name); },
            httpRequest: { "POST /channels/:id/messages": fn, "PATCH /channels/:id/messages/:id": fn } });
    };
    export const GA = listener("GA", "A", "it");
    export const GB = listener("GB", "B", "it");
    export const PR = raw("PR", "P", "it");
    export const OL = listener("OL", "o");
    export const OR = raw("OR", "r");
`;
const ALL = ["GA", "GB", "PR", "OL", "OR"], GUARDS = new Set(["GA", "GB", "PR"]);
const MARK = { GA: "A", GB: "B", PR: "P", OL: "o", OR: "r" };
const enabled = new Map();
G.on = name => enabled.get(name) === true;
// The call of name in start st ends now, with its change (or a cancel): does it count?
const ends = (name, st, cancel) => {
    const live = G.starts[name] === st && G.on(name);
    if (live && !cancel) (G.legit[name] ??= new Set()).add(st);
    if (live && cancel) G.cancelled = true;
};
const marks = (content, n) => [...content.matchAll(new RegExp(` ${MARK[n]}(\\d+)`, "g"))].map(m => +m[1]);
const request = () => rnd() < 0.3
    ? [EDIT, "/channels/1/messages/2", JSON.stringify({ content: "m" })]
    : [SEND, "/channels/1/messages", JSON.stringify({ content: "m", nonce: "1" })];
const begin = (C, log) => {
    for (const n of ALL) { enabled.set(n, false); C.syncOne(n); }
    G.legit = {}; G.cancelled = false;
    const atStart = ALL.filter(() => rnd() < 0.6);
    for (const n of atStart) { enabled.set(n, true); C.syncOne(n); }
    log.push(`on: ${atStart.join("+") || "none"}`);
    return atStart;
};
const toggle = (C, log) => { const n = pick(ALL); enabled.set(n, !G.on(n)); C.syncOne(n); log.push(`${n} ${G.on(n) ? "on" : "off"}`); };

let failures = 0;
const fail = (what, log) => { if (failures++ < 5) check(`${what}\n    events: ${log.join(", ")}`, false, true); };

// ---- a host that answers later (a phone) ---------------------------------------------------------
{
    let now = 1000;
    const answers = [], toasts = [];
    const C = bootCinder({
        now: () => now,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "ios", client: "react-native", arch: "arm64", features: PHONE }),
        httpDone: (n, answer) => { answers.push([n, answer]); return true; },
        toast: m => { toasts.push(String(m)); return true; },
        pluginEnabled: name => enabled.get(name) ?? false,
    }, { without: ["runJobs", "waitIO"], allowErrors: /listener failed|Listener encountered|http req:|boom/ });
    const pending = [];
    // at once (a value), or later: a gate the random events open, fail or never answer
    G.call = (name, st, apply) => {
        const cancel = rnd() < 0.08;
        if (rnd() < 0.25) { ends(name, st, cancel); return apply(cancel); }
        return new Promise((ok, no) => pending.push({ name, st, cancel, done: false,
            ok() { ends(name, st, this.cancel); ok(apply(this.cancel)); }, no }));
    };
    await bundle([{ ts: PLUGINS }], { imports: BOOT_IMPORTS });

    let cancels = 0, sent = 0;
    for (let run = 0; run < RUNS; run++) {
        const log = [];
        const atStart = begin(C, log);
        answers.length = 0; toasts.length = 0; pending.length = 0;
        const [key, path, body] = request();
        log.push(key === EDIT ? "edit" : "send");
        const judge = text => {
            const guardsOn = atStart.filter(n => GUARDS.has(n) && G.on(n));
            // (one switched on after the message was sent is asked if its turn hasn't passed: it may
            // hold the message too, and be named)
            const open = ALL.filter(n => GUARDS.has(n) && G.on(n) && !G.legit[n]?.has(G.starts[n]));
            const named = toasts.map(t => /Not sent: (\w+)/.exec(t)?.[1]).filter(Boolean);
            if (named.some(n => !open.includes(n))) return fail(`${named} named, not a protecting plugin that is on and unfinished (${open})`, log);
            if (text === "CANCEL") {
                cancels++;
                if (!open.length && !G.cancelled) return fail("cancelled, though no plugin cancelled it and every protecting plugin that is on had finished (or is off)", log);
                return;
            }
            sent++;
            const content = text === "" ? "m" : JSON.parse(text).content;
            for (const n of guardsOn) if (!marks(content, n).length) return fail(`sent without ${n}, which is on (${content})`, log);
            for (const n of ALL) for (const st of marks(content, n))
                if (!G.legit[n]?.has(st)) return fail(`${n}'s change from start ${st} went out, which wasn't current when it finished (${content})`, log);
        };
        const first = C.http(key, path, 0, body);
        if (first === "" || first === "CANCEL" || !JSON.parse(first).pending) { judge(first); continue; }
        const t0 = now;
        await settled();
        for (let step = 0; step < 24 && !answers.length; step++) {
            const r = rnd();
            const open = pending.filter(p => !p.done);
            if (r < 0.35 && open.length) { const p = pick(open); p.done = true; p.ok(); log.push(`${p.name}@${p.st} ${p.cancel ? "cancels" : "finishes"}`); }
            else if (r < 0.5 && open.length) { const p = pick(open); p.done = true; p.no(new Error("boom")); log.push(`${p.name}@${p.st} fails`); }
            else if (r < 0.8) toggle(C, log);
            else { now += 1500; C.tick(); log.push("+1.5 s"); }
            await settled();
        }
        if (!answers.length) { now = t0 + 5000; C.tick(); log.push("time limit"); await settled(); }
        if (answers.length !== 1) { fail(`${answers.length} answers before the rest ends`, log); continue; }
        judge(answers[0][1]);
        for (const p of pending) if (!p.done) { p.done = true; p.ok(); }
        await settled();
        if (answers.length !== 1) fail("a second answer came later", log);
    }
    check(`phone: ${RUNS} random orders of events (seed ${SEED}): the rule holds (${sent} sent, ${cancels} cancelled)`, failures, 0);
}

// ---- the desktop core: it waits inside the request, can't cancel ----------------------------------
{
    failures = 0;
    const warns = [];
    let offNamed = null;
    const D = bootCinder({
        now: () => 1000,
        log: (l, t) => {
            if (l !== "warn") return;
            warns.push(String(t));
            const n = /^\[(\w+)\]/.exec(String(t))?.[1];
            if (n && ALL.includes(n) && !G.on(n)) offNamed ??= `${n} named while off: ${t}`;
        },
        pluginEnabled: name => enabled.get(name) ?? false,
    }, { allowErrors: /listener failed|Listener encountered|http req:|boom/ });
    // at once, or a thenable that answers when asked (the core runs its jobs inside the wait),
    // after switching plugins off and on at random
    let log = [];
    G.call = (name, st, apply) => {
        const cancel = rnd() < 0.08;
        if (rnd() < 0.3) { ends(name, st, cancel); return apply(cancel); }
        return { then(ok, no) {
            for (let k = Math.floor(rnd() * 3); k > 0; k--) toggle(D, log);
            if (rnd() < 0.25) { log.push(`${name}@${st} fails`); no(new Error("boom")); return; }
            log.push(`${name}@${st} ${cancel ? "cancels" : "finishes"}`);
            ends(name, st, cancel); ok(apply(cancel));
        } };
    };
    await bundle([{ ts: PLUGINS }], { imports: BOOT_IMPORTS });

    let sent = 0;
    for (let run = 0; run < RUNS; run++) {
        log = [];
        const atStart = begin(D, log);
        warns.length = 0; offNamed = null;
        const [key, path, body] = request();
        log.push(key === EDIT ? "edit" : "send");
        const out = D.http(key, path, 0, body);
        if (out === "CANCEL") { fail("cancelled on a host that can't cancel", log); continue; }
        sent++;
        if (offNamed) fail(offNamed, log);
        const content = out === "" ? "m" : JSON.parse(out).content;
        for (const n of ALL) for (const st of marks(content, n))
            if (!G.legit[n]?.has(st)) fail(`${n}'s change from start ${st} went out, which wasn't current when it finished (${content})`, log);
        for (const n of atStart.filter(n => GUARDS.has(n) && G.on(n)))
            if (!marks(content, n).length && !warns.some(w => w.startsWith(`[${n}]`)) && !G.cancelled)
                fail(`sent without ${n}, which is on, and nothing logged (${content})\n    log: ${warns.join(" | ")}`, log);
    }
    check(`desktop: ${RUNS} random orders of events (seed ${SEED}): the rule holds (${sent} sent)`, failures, 0);
}
done();
