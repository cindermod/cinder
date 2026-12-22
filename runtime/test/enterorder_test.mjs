// Node test: the desktop core's Enter (@api/MessageEvents preSend) against random orders of events,
// with a fixed seed (a failure can be run again). Listeners answer at once, within the short wait at
// Enter, later (in the background) or never; they fail or cancel; plugins are switched off and on
// at random; the time runs out; Enter is pressed again. When Enter lets the message go, its request
// follows (the listeners that didn't run at Enter run there, answering at once). The rule:
// - what goes out: each protecting plugin that was on at the first Enter and is on now has its
//   change in it (or is logged as failed on the request, where the core can't stop it); every
//   change comes from a start of its plugin that was current when it finished, and none twice;
// - kept in the box (CANCEL) only for a protecting plugin that is on and still at work or failed,
//   or a listener that cancelled; a not-sent toast names only a protecting plugin that is on;
// - a protecting plugin's cancel at Enter always holds the message there: two plugins that only
//   look at the attachments (one protecting, one not), at any place in the row, never change what
//   the others decide (also when the request then has files, and they are asked again there).
// Run: node runtime/test/enterorder_test.mjs [runs] [seed] (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const RUNS = +(process.argv[2] ?? 3000), SEED = +(process.argv[3] ?? 304);
const SEND = "req:POST /channels/:id/messages";
const settled = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
let seed = SEED >>> 0;
const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const pick = list => list[Math.floor(rnd() * list.length)];

const ALL = ["GA", "GB", "OL", "OS", "RG", "RO"], GUARDS = new Set(["GA", "GB"]), READERS = new Set(["RG", "RO"]);
const MARK = { GA: "A", GB: "B", OL: "o", OS: "s" };
const enabled = new Map(), toasts = [], warns = [];
let now = 1000, badToast = null;
const on = n => enabled.get(n) === true;
const C = bootCinder({
    now: () => now, pluginEnabled: n => on(n),
    log: (l, t) => { if (l === "warn") warns.push(String(t)); },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true,
    toast: m => {
        toasts.push(String(m));
        const n = /Not sent: (\w+)/.exec(String(m))?.[1];
        // (any plugin that is on may be named for its own cancel on the request: refused, as in Vencord)
        const cancelled = /Not sent: \w+ cancelled it/.test(String(m)) && G.phase === "request" && G.cancelledAny.has(n);
        if (n && !cancelled && !(GUARDS.has(n) && on(n))) badToast ??= `a not-sent toast names ${n}, which is off or protects nothing`;
        return true;
    },
}, { allowErrors: /Listener encountered|listener failed|boom/ });

// G.phase: "enter" (preSend) or "request"; at Enter a call may answer later, on the request at once.
const G = { starts: {}, legit: {}, cancelled: false, cancelledBy: new Set(), cancelledAny: new Set(), phase: "enter", pending: [] };
globalThis.eo = G;
const ends = (name, st, cancel) => {
    const live = G.starts[name] === st && on(name);
    if (live && !cancel) (G.legit[name] ??= new Set()).add(st);
    // (cancelledAny: for this message, at Enter too: an ordinary answer from Enter is carried to the request)
    if (live && cancel) { G.cancelled = true; G.cancelledBy.add(name); G.cancelledAny.add(name); if (G.inPreSend && GUARDS.has(name)) G.enterCancel ??= name; }
};
G.call = (name, st, apply) => {
    if (G.phase === "enter") G.asked.add(name);   // (at an Enter or in its run in the background)
    const r = rnd(), cancel = rnd() < 0.06;
    if (r < 0.08) { if (G.phase === "request" && GUARDS.has(name) && on(name) && G.starts[name] === st) G.guardFailed = true; throw new Error("boom"); }
    if (G.phase === "request" || r < 0.4) {
        if (G.phase === "request" && cancel && G.starts[name] === st && on(name)) G.reqCancel = name;   // (called on the request itself)
        ends(name, st, cancel); return apply(cancel);
    }
    // Answers as thenables that call back at once once settled (Node can't run promise jobs inside the
    // core's synchronous waits; the core's runJobs does): within the wait at Enter, or later (pending)
    const t = thenable();
    if (r < 0.55) { t.then = (a, b) => { if (!t.state) { ends(name, st, cancel); t.settle(1, apply(cancel)); } return t.call(a, b); }; return t; }
    G.pending.push({ name, st, cancel, done: false, ok() { ends(name, st, this.cancel); t.settle(1, apply(this.cancel)); }, no: e => t.settle(2, e) });
    return t;
};
function thenable() {
    const t = { state: 0, value: undefined, cbs: [] };
    t.settle = (k, v) => { if (t.state) return; t.state = k; t.value = v; for (const [a, b] of t.cbs.splice(0)) (k === 1 ? a : b)?.(v); };
    t.call = (a, b) => { if (t.state === 1) a?.(t.value); else if (t.state === 2) b?.(t.value); else t.cbs.push([a, b]); };
    t.then = t.call;
    return t;
}
await bundle({ ts: `
    import definePlugin from "@utils/types";
    const G = globalThis.eo;
    const make = (name, mark, protects) => definePlugin({ name, description: "d", authors: [], protects,
        start() { G.starts[name] = (G.starts[name] ?? 0) + 1; },
        onBeforeMessageSend(_, m) { const st = G.starts[name]; return G.call(name, st, cancel => { if (cancel) return { cancel: true }; m.content += " " + mark + st; }); } });
    export const GA = make("GA", "A", "it");
    export const GB = make("GB", "B", "more");
    export const OL = make("OL", "o");
    export const OS = make("OS", "s");
    // (they only look at the files, at once)
    const reads = (name, protects) => definePlugin({ name, description: "d", authors: [], protects,
        onBeforeMessageSend(_, m, o, p) { G.reads = (G.reads ?? 0) + 1; void p.hasAttachments; } });
    export const RG = reads("RG", "files");
    export const RO = reads("RO");
` }, { imports: BOOT_IMPORTS });
const set = (n, v) => { enabled.set(n, v); C.syncOne(n); };
const marks = (content, n) => [...content.matchAll(new RegExp(` ${MARK[n]}(\\d+)`, "g"))].map(m => +m[1]);

let failures = 0, sent = 0, kept = 0, refused = 0;
const fail = (what, log) => { if (failures++ < 5) check(`${what}\n    events: ${log.join(", ")}`, false, true); };
for (let run = 0; run < RUNS; run++) {
    for (const n of ALL) set(n, false);
    const atStart = ALL.filter(() => rnd() < 0.65);
    for (let i = atStart.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [atStart[i], atStart[j]] = [atStart[j], atStart[i]]; }   // any order in the row
    for (const n of atStart) set(n, true);
    G.legit = {}; G.cancelledAny = new Set(); G.asked = new Set(); G.toggled = new Set(); G.pending.length = 0; toasts.length = 0; warns.length = 0; badToast = null;
    const ch = String(run);   // a channel of its own each run: no run left over from the last
    const text = "m";
    const log = [`on: ${atStart.join("+") || "none"}`];
    const enter = () => {
        G.phase = "enter"; G.cancelled = false; G.cancelledBy.clear();
        const before = toasts.length;
        G.inPreSend = true; G.enterCancel = null;
        const out = C.preSend(text, ch);
        G.inPreSend = false;
        log.push(`Enter: ${out || "sent"}`);
        if (out === "" && G.enterCancel) fail(`let go at Enter, though ${G.enterCancel} cancelled there`, log);
        // every protecting plugin that is on, and was so all along, had its say before the message went
        const skipped = out === "" ? [...GUARDS].filter(n => on(n) && atStart.includes(n) && !G.toggled.has(n) && !G.asked.has(n)) : [];
        if (skipped.length) fail(`let go at Enter without asking ${skipped.join("+")}, which is on and protects something`, log);
        if (out === "CANCEL" || out === "HOLD") {
            kept++;
            const named = toasts.slice(before).some(t => /Not sent/.test(t));
            const working = G.pending.some(p => !p.done && GUARDS.has(p.name) && on(p.name) && G.starts[p.name] === p.st);
            if (!named && !working && !G.cancelled) fail("kept in the box, though no protecting plugin that is on is at work or failed, and nothing cancelled", log);
            return false;
        }
        // let go: its request follows
        // (the answers still to come of ordinary listeners asked at Enter: here by now, as the request
        // waits for them; one that never comes would hold it up to 5 s)
        G.phase = "request"; G.cancelled = false; G.guardFailed = false; G.reqCancel = null; G.cancelledBy.clear(); warns.length = 0;
        for (const p of G.pending) if (!p.done && !GUARDS.has(p.name)) { p.done = true; p.ok(); }
        const files = rnd() < 0.3;   // (with files: the ones that looked at them are asked again)
        if (files) log.push("with files");
        const a = C.http(SEND, `/channels/${ch}/messages`, 0, JSON.stringify({ content: text, nonce: "1", ...(files ? { attachments: [{ id: "0", filename: "a.png" }] } : {}) }));
        if (a === "CANCEL") { fail("the request was cancelled on a core that can't cancel", log); return true; }
        // refused ("{}": Discord turns it down) only for a cancel there or a protecting plugin that failed there
        if (a === "{}") {
            refused++;
            log.push("refused");
            if (!G.cancelledAny.size && !G.guardFailed) fail("refused, though nothing cancelled and no protecting plugin failed on the request", log);
            return true;
        }
        if (G.reqCancel) fail(`${G.reqCancel} cancelled on the request, and it went out`, log);
        sent++;
        const content = a === "" ? text : JSON.parse(a).content;
        log.push(`sent: ${content}`);
        for (const n of ALL.filter(n => !READERS.has(n))) {
            const ms = marks(content, n);
            if (ms.length > 1) fail(`${n}'s change went out ${ms.length} times (${content})`, log);
            for (const st of ms) if (!G.legit[n]?.has(st)) fail(`${n}'s change from start ${st} went out, which wasn't current when it finished (${content})`, log);
        }
        for (const n of atStart.filter(n => GUARDS.has(n) && on(n)))
            // (an ordinary listener's cancel the request can't carry out never costs a protecting change)
            if (!marks(content, n).length && !warns.some(w => w.startsWith(`[${n}]`)) && ![...G.cancelledBy].some(c => GUARDS.has(c)))
                fail(`sent without ${n}, which is on, and nothing logged (${content})`, log);
        return true;
    };
    let over = enter();
    for (let step = 0; step < 16 && !over; step++) {
        const r = rnd();
        const open = G.pending.filter(p => !p.done);
        if (r < 0.3 && open.length) { const p = pick(open); p.done = true; p.ok(); log.push(`${p.name}@${p.st} ${p.cancel ? "cancels" : "finishes"}`); }
        else if (r < 0.4 && open.length) { const p = pick(open); p.done = true; p.no(new Error("boom")); log.push(`${p.name}@${p.st} fails`); }
        else if (r < 0.65) { const n = pick(ALL); set(n, !on(n)); G.toggled.add(n); log.push(`${n} ${on(n) ? "on" : "off"}`); }
        else if (r < 0.8) { now += 2000; C.tick(); log.push("+2 s"); }
        else { await settled(); over = enter(); continue; }
        await settled();
    }
    if (badToast) fail(badToast, log);
    for (const p of G.pending) if (!p.done) { p.done = true; p.no(new Error("boom")); }
    now += 20000; C.tick(); await settled();
}
check(`${RUNS} random orders of events at Enter (seed ${SEED}): the rule holds (${sent} sent, ${refused} refused, ${kept} times kept in the box)`, failures, 0);
done();
