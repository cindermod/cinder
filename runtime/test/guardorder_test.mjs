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
const G = { starts: {}, legit: {}, cancelled: false, cancelledBy: new Set() };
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
    if (live && cancel) { G.cancelled = true; G.cancelledBy.add(name); }
};
const marks = (content, n) => [...content.matchAll(new RegExp(` ${MARK[n]}(\\d+)`, "g"))].map(m => +m[1]);
const request = () => rnd() < 0.3
    ? [EDIT, "/channels/1/messages/2", JSON.stringify({ content: "m" })]
    : [SEND, "/channels/1/messages", JSON.stringify({ content: "m", nonce: "1" })];
const begin = (C, log) => {
    for (const n of ALL) { enabled.set(n, false); C.syncOne(n); }
    G.legit = {}; G.cancelled = false; G.cancelledBy = new Set();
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

// ---- the desktop core: it waits inside the request, can't cancel, refuses a message ("{}") --------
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

    let sent = 0, refused = 0;
    for (let run = 0; run < RUNS; run++) {
        log = [];
        const atStart = begin(D, log);
        warns.length = 0; offNamed = null;
        const [key, path, body] = request();
        log.push(key === EDIT ? "edit" : "send");
        const out = D.http(key, path, 0, body);
        if (out === "CANCEL") { fail("cancelled on a host that can't cancel", log); continue; }
        // refused: "{}", which Discord turns down; only for a cancel or a protecting plugin that failed,
        // took too long or is owed, and said so
        if (out === "{}") {
            refused++;
            if (!warns.some(w => /refused/.test(w))) fail(`refused without saying why\n    log: ${warns.join(" | ")}`, log);
            continue;
        }
        if (G.cancelledBy.size) fail(`${[...G.cancelledBy].join("+")} cancelled it, and it went out`, log);
        if (warns.some(w => /can't stop a request yet/.test(w))) fail(`a message went out on a cancel or a failed protection\n    log: ${warns.join(" | ")}`, log);
        sent++;
        if (offNamed) fail(offNamed, log);
        const content = out === "" ? "m" : JSON.parse(out).content;
        for (const n of ALL) for (const st of marks(content, n))
            if (!G.legit[n]?.has(st)) fail(`${n}'s change from start ${st} went out, which wasn't current when it finished (${content})`, log);
        for (const n of atStart.filter(n => GUARDS.has(n) && G.on(n)))
            if (!marks(content, n).length && !warns.some(w => w.startsWith(`[${n}]`)))
                fail(`sent without ${n}, which is on, and nothing logged (${content})\n    log: ${warns.join(" | ")}`, log);
    }
    check(`desktop: ${RUNS} random orders of events (seed ${SEED}): the rule holds (${sent} sent, ${refused} refused)`, failures, 0);
}

// ---- AnonymiseFileNames: uploads asked for, answered or not, abandoned, retried; messages sent and
// tried again, in both shapes (with Discord's upload name, and without: a phone); the setting
// switched on and off at random. The rule, for each file of each message:
// - a message tried again (the same nonce) names a file as its first try did once that was a
//   made-up name, whatever happened to the uploads since;
// - with Discord's upload name of a known upload: that upload's name (unless the rule above);
// - the original name only when the newest upload of that file kept it (made with the setting
//   off), or there is none and the setting is off.
// Discord's answers come at once or later, in any order. One whose upload name has no ending,
// given while other uploads of that id wait for theirs, could be any of theirs: a message with it
// takes one of the names of those of its own file, and never the original when one of them has a
// made-up name. A file's name is only ever replaced by a made-up name of its own (same ending and
// spoiler mark, never another file's), and with the setting off and no made-up upload of it, never.
{
    failures = 0;
    const SLOT = "req:POST /channels/:id/attachments", RES = "res:POST /channels/:id/attachments";
    const E = bootCinder({
        now: () => 1000,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "ios", client: "react-native", arch: "arm64", features: PHONE }),
        httpDone: () => true, pluginEnabled: name => name === "AnonymiseFileNames",
    }, { without: ["runJobs", "waitIO"] });
    const [{ default: Anon }] = await bundle(["plugins/anonymiseFileNames/index.ts"], { imports: BOOT_IMPORTS });
    E.sync();
    Anon.settings.store.method = 0;   // Random: every name its own
    const FILES = ["a.png", "b.txt", "SPOILER_c.png"], IDS = ["0", "1"], CHANNELS = ["1", "2"];
    let counter = 0, checked = 0;
    for (let run = 0; run < Math.ceil(RUNS / 10); run++) {
        const slots = [], messages = [], first = new Map(), log = [], later = [], ambiguous = new Map();
        const answer = ({ ch, made, list }) => {
            E.http(RES, `/channels/${ch}/attachments`, 200, JSON.stringify({ attachments: list }));
            list.forEach((l, k) => {
                const m = made[k];
                // the uploads this answer could be for: of its id, still without one (or as unclear)
                const could = slots.filter(s => s.ch === ch && s.id === m.id && (!s.token || ambiguous.has(s.token)));
                if (!l.upload_filename.endsWith(`/${m.name}`) && could.length > 1) ambiguous.set(l.upload_filename, could);
                m.token = l.upload_filename;
            });
            log.push(`answer ${ch}: ${list.map(l => `${l.id}@${l.upload_filename}`).join(" ")}`);
        };
        for (let step = 0; step < 40; step++) {
            const r = rnd();
            const ch = `${run}${pick(CHANNELS)}`;   // channels of their own: no upload of an earlier run waits there
            if (later.length && r > 0.9) { answer(later.splice(Math.floor(rnd() * later.length), 1)[0]); continue; }
            if (r < 0.1) { Anon.settings.store.anonymiseByDefault = !Anon.settings.store.anonymiseByDefault; log.push(`setting ${Anon.settings.store.anonymiseByDefault ? "on" : "off"}`); }
            else if (r < 0.45) {   // an upload slot for one or two files
                // (ids differ within a request, as Discord's do; file names may repeat)
                const ids = rnd() < 0.5 ? IDS : [...IDS].reverse();
                const files = (rnd() < 0.7 ? [0] : [0, 1]).map(k => ({ id: ids[k], filename: pick(FILES) }));
                const a = E.http(SLOT, `/channels/${ch}/attachments`, 0, JSON.stringify({ files }));
                const names = a === "" ? files.map(f => f.filename) : JSON.parse(a).files.map(f => f.filename);
                const made = files.map((f, k) => ({ ch, id: f.id, original: f.filename, name: names[k], token: null, at: counter++ }));
                slots.push(...made);
                log.push(`slot ${ch}: ${made.map(m => `${m.id}/${m.original}->${m.name}`).join(" ")}`);
                if (rnd() < 0.6) {   // Discord's answer (else: never seen, or the upload is abandoned)
                    const list = made.map(m => ({ id: +m.id, upload_url: "https://x", upload_filename: rnd() < 0.5 ? `u/${counter++}/${m.name}` : `u/opaque${counter++}` }));
                    if (rnd() < 0.5) answer({ ch, made, list });
                    else later.push({ ch, made, list });   // later, in any order with the others
                }
            } else {   // a message: a new one, or one tried again (the same nonce)
                let m;
                if (messages.length && rnd() < 0.4) {
                    m = pick(messages);
                    // tried again: the same files; with Discord's upload names the latest the host knows
                    m = { ...m, atts: m.atts.map(a => {
                        const newer = slots.filter(s => s.ch === m.ch && s.id === a.id && s.original === a.filename && s.token).pop();
                        return m.shape && newer && rnd() < 0.5 ? { ...a, uploaded_filename: newer.token } : a;
                    }) };
                } else {
                    const shape = rnd() < 0.5;   // with Discord's upload names
                    const mine = slots.filter(s => s.ch === ch);
                    // one file or two (ids differ within a message), of uploads or not
                    const one = () => mine.length && rnd() < 0.8 ? pick(mine) : { id: pick(IDS), original: pick(FILES), token: null };
                    const chosen = [one()];
                    if (rnd() < 0.4) { const b = one(); if (b.id !== chosen[0].id) chosen.push(b); }
                    const atts = chosen
                        .map(s => ({ id: s.id, filename: s.original, ...(shape && s.token ? { uploaded_filename: s.token } : {}) }));
                    m = { ch, nonce: String(counter++), atts, shape };
                    messages.push(m);
                }
                const a = E.http(SEND, `/channels/${m.ch}/messages`, 0, JSON.stringify({ content: "", nonce: m.nonce, attachments: m.atts }));
                const got = a === "" ? m.atts.map(x => x.filename) : JSON.parse(a).attachments.map(x => x.filename);
                log.push(`send ${m.ch}#${m.nonce}: ${m.atts.map((x, k) => `${x.id}/${x.filename}${x.uploaded_filename ? `@${x.uploaded_filename}` : ""}->${got[k]}`).join(" ")}`);
                m.atts.forEach((x, k) => {
                    checked++;
                    const name = got[k], key = `${m.ch}/${m.nonce}/${x.id}/${x.filename}`;
                    if (first.has(key)) { if (name !== first.get(key)) fail(`tried again, ${x.filename} became ${name}, not ${first.get(key)} as before`, log); return; }
                    if (name !== x.filename) first.set(key, name);
                    const known = x.uploaded_filename && slots.find(s => s.ch === m.ch && s.token === x.uploaded_filename);
                    const own = s => s.ch === m.ch && s.original === x.filename;
                    const mark = n => n.startsWith("SPOILER_") ? "SPOILER_" : "", end = n => n.slice(n.lastIndexOf("."));
                    if (name !== x.filename) {
                        if (mark(name) !== mark(x.filename) || end(name) !== end(x.filename) || FILES.includes(name) || slots.some(s => !own(s) && s.ch === m.ch && s.name === name))
                            fail(`${x.filename} named ${name}: not a made-up name of its own`, log);
                        if (!Anon.settings.store.anonymiseByDefault && !slots.some(s => own(s) && s.name !== s.original))
                            fail(`${x.filename} renamed to ${name} with the setting off and no made-up upload of it`, log);
                    }
                    const could = x.uploaded_filename && ambiguous.get(x.uploaded_filename)?.filter(s => own(s) && s.id === x.id);
                    if (could?.length) {
                        const madeUp = could.filter(s => s.name !== s.original).map(s => s.name);
                        if (madeUp.length ? !madeUp.includes(name) : name !== x.filename)
                            fail(`${x.filename} with upload ${x.uploaded_filename} named ${name}, not ${madeUp.length ? `a made-up name of the uploads of its own it could be (${madeUp})` : "as it is (it could be only plain uploads of its own)"}`, log);
                    } else if (known && own(known) && !ambiguous.has(x.uploaded_filename) && name !== known.name) fail(`${x.filename} with upload ${x.uploaded_filename} named ${name}, not that upload's ${known.name}`, log);
                    if (name === x.filename && !known) {
                        const newest = slots.filter(s => s.ch === m.ch && s.id === x.id && s.original === x.filename).pop();
                        if (newest ? newest.name !== newest.original : Anon.settings.store.anonymiseByDefault)
                            fail(`${x.filename} went out under its original name (newest upload: ${newest ? newest.name : "none"}, setting ${Anon.settings.store.anonymiseByDefault ? "on" : "off"})`, log);
                    }
                });
            }
        }
    }
    check(`uploads: ${Math.ceil(RUNS / 10)} random runs of 40 events (seed ${SEED}): each file named by the rule (${checked} files)`, failures, 0);
}
done();
