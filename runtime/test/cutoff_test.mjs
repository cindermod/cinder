// Node test: a file name AnonymiseFileNames made up never goes back to the original, on the desktop
// core (it waits inside a request, refuses what must not go, and sends __native.httpFallback when
// the call is cut off: core/js.cpp cinder_js_http). With a cancel, a failure, a listener that is too
// slow, the order the other way round, a call cut off (JavaScript busy), and a retry.
// Run: node runtime/test/cutoff_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages", SLOT = "req:POST /channels/:id/attachments";
const logs = [], toasts = [];
let now = 1000, fallback = null, fallbacks = 0, guarded = null, logCut = 0;
const notices = new Map();
const off = new Set(["Starter"]);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const waitIO = ms => { const t = Date.now(); Atomics.wait(sleeper, 0, 0, ms); now += Date.now() - t; return false; };
const stored = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), log: (l, t) => { if (logCut > 0) { logCut--; throw new Error("boom: cut off"); } logs.push([l, String(t)]); },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, runJobs: () => { }, waitIO, toast: m => { toasts.push(String(m)); return true; },
    httpFallback: t => { fallback = String(t); fallbacks++; },
    httpGuarded: t => { guarded = JSON.parse(t); },
    noticeShow: (id, text) => { notices.set(String(id), String(text)); return true; }, noticeClear: id => { notices.delete(String(id)); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /Listener encountered|listener failed|boom|: Error\b/ });

// (what the core would send were the call cut off right where a plugin runs: P.at)
globalThis.co = { at: [], starts: 0, ticks: {}, blocks: [], fb: () => fallback };
const [T, { default: Anon }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    const P = globalThis.co;
    const mark = (who, m) => { if (m.includes("cut")) P.at.push([who, P.read()]); };
    // (listed before AnonymiseFileNames: its handler runs first)
    export const Early = definePlugin({ name: "Early", description: "d", authors: [], protects: "early",
        httpRequest: {
            "POST /channels/:id/messages"(body) { if (body.content.includes("early")) return globalThis.__cinder.CANCEL; },
            "POST /channels/:id/attachments"() {
                if (P.slot) P.at.push(["Early", P.raw()]);
                if (P.slotCancel) return globalThis.__cinder.CANCEL;
                if (P.slotThrow) throw new Error("boom");
            },
        } });
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        httpBlock: { "POST /channels/:id/typing"() { P.blocks.push(["Guard", P.fb()]); if (P.blockThrow) throw new Error("boom"); } },
        onBeforeMessageSend(_, m) {
            mark("Guard", m.content);
            if (m.content.includes("pthrow")) throw new Error("boom");
            if (m.content.includes("pveto")) return { cancel: true };
            if (m.content.includes("pslow")) return new Promise(() => { });
        } });
    export const Ordinary = definePlugin({ name: "Ordinary", description: "d", authors: [],
        httpBlock: { "POST /channels/:id/typing"() { P.blocks.push(["Ordinary", P.fb()]); } },
        onBeforeMessageSend(_, m) {
            mark("Ordinary", m.content);
            if (m.content.includes("othrow")) throw new Error("boom");
            if (m.content.includes("oveto")) return { cancel: true };
            if (m.content.includes("oslow")) return new Promise(() => { });
            m.content += " [o]";
        } });
    // (a protecting plugin whose start is cut off: see cutStart below)
    export const Starter = definePlugin({ name: "Starter", description: "d", authors: [], protects: "starts",
        start() { const run = ++P.starts; P.ticks[run] = 0; setInterval(() => P.ticks[run]++, 1000); },
        stop() { if (P.stopFails) { P.stopFails--; throw new Error("boom: stop"); } },
        httpRequest: { "POST /channels/:id/attachments"() { } },
        onBeforeMessageSend() { }, onBeforeMessageEdit() { },   // (listeners as fields: they count for their routes while it is down)
        httpBlock: { "POST /channels/:id/typing"() { } } });
    export const Last = definePlugin({ name: "Last", description: "d", authors: [],
        httpRequest: {
            "POST /channels/:id/messages"(body) { mark("Last", body.content); },
            "POST /channels/:id/attachments"() { if (P.slot) P.at.push(["Last", P.raw()]); },
            "GET /users/@me"() { P.at.push(["Plain", P.raw()]); },
        } });
` }, "plugins/anonymiseFileNames/index.ts"], { imports: BOOT_IMPORTS });
co.raw = () => fallback === null ? null : fallback === "" ? "(as it came)" : JSON.parse(fallback).files?.map(f => f.filename);
co.read = () => fallback === null ? null : fallback === "" ? "(as it came)" : fallback === "{}" ? "{}" : JSON.parse(fallback).attachments?.[0]?.filename ?? "(no files)";
C.sync();
Anon.settings.store.anonymiseByDefault = true;
Anon.settings.store.method = 1; Anon.settings.store.consistent = "made";

let nonce = 0;
// A message with one file: its upload slot first (the made-up name), then the message.
function send(content, sameNonce) {
    const slot = JSON.parse(C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "original.png", id: "0", file_size: 1 }] })));
    const made = slot.files[0].filename;
    if (!sameNonce) nonce++;
    fallback = null; co.at.length = 0;
    const a = C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content, tts: false, nonce: String(nonce),
        attachments: [{ id: "0", filename: "original.png", uploaded_filename: `u/${made}` }] }));
    const name = a === "" ? "original.png" : a === "{}" ? "{}" : JSON.parse(a).attachments[0].filename;
    return { made, name, sent: a === "{}" ? "{}" : name === made ? "the made-up name" : name };
}
const reset = () => { logs.length = 0; toasts.length = 0; };

// ---- 1. the cases ---------------------------------------------------------------------------------
reset();
check("a plain send: the slot's made-up name", [send("hi").sent, send("hi").made === "made.png"], ["the made-up name", true]);
check("AnonymiseFileNames, then an ordinary plugin cancels: refused, nothing of it sent", send("oveto").sent, "{}");
check("AnonymiseFileNames, then a protecting plugin cancels: refused", send("pveto").sent, "{}");
check("the other way round, a protecting handler before AnonymiseFileNames cancels: refused", send("early").sent, "{}");
check("an ordinary plugin throws: sent with the made-up name (it loses only its own changes)", send("othrow").sent, "the made-up name");
check("a protecting plugin throws: refused", send("pthrow").sent, "{}");
check("an ordinary plugin too slow: sent after its time with the made-up name", send("oslow").sent, "the made-up name");
check("a protecting plugin too slow: refused", send("pslow").sent, "{}");
check("at Enter an ordinary plugin cancels: kept in the box, no request at all", C.preSend("oveto at enter", "1"), "CANCEL");

// ---- 2. cut off (JavaScript busy: the core's time budget) ----------------------------------------
// What the core has to send at each point, were the call cut off there.
send("cut");
check("cut off while a protecting plugin is still due: refused; after them: the made-up name, never the original",
    co.at, [["Guard", "{}"], ["Last", "made.png"], ["Ordinary", "made.png"]]);
check("... before any handler ran: refused", (() => { fallback = null; C.http(SEND, "/channels/1/messages", 0, "{\"content\":\"x\"}"); return fallback !== null; })(), true);
off.add("Guard"); off.add("Early"); C.syncOne("Guard"); C.syncOne("Early");
send("cut");
check("only AnonymiseFileNames protecting: cut off after it, the made-up name", co.at, [["Last", "made.png"], ["Ordinary", "made.png"]]);
off.delete("Guard"); off.delete("Early"); C.syncOne("Guard"); C.syncOne("Early");

// The upload slot: never refused, never the original name: neutral names while a protecting handler
// is due, then AnonymiseFileNames' made-up ones.
co.at.length = 0; fallback = null; co.slot = true;
C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "cut me.png", id: "0" }, { filename: "SPOILER_cut.tar.gz", id: "1" }, { filename: "cut", id: "2" }] }));
check("cut off on the upload slot while a protecting handler is due: neutral names (the spoiler kept); after them, the made-up ones",
    co.at, [["Early", ["file.png", "SPOILER_file.tar.gz", "file"]], ["Last", ["made.png", "SPOILER_made.tar.gz", "made"]]]);
co.at.length = 0; fallback = null;
C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: ["cut.note", ".note", "SPOILER_.note", "Arztbrief 03.12.24", "cut Anna.M"].map((filename, id) => ({ filename, id: String(id) })) }));
check("... the endings as AnonymiseFileNames keeps them (cinder/fileTypes): a dotfile, a date, an initial are all name",
    co.at[0], ["Early", ["file", "file", "SPOILER_file", "file", "file"]]);
// failing or cancelled there before AnonymiseFileNames had its turn: neutral names too, never the original
const slotOut = () => { const r = C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "Anna.png", id: "0" }] })); return r === "" ? "(as it came)" : JSON.parse(r).files.map(f => f.filename); };
co.slot = false; co.slotCancel = true;
check("a protecting plugin cancels the upload slot before AnonymiseFileNames ran: neutral names", slotOut(), ["file.png"]);
co.slotCancel = false; co.slotThrow = true;
check("... it fails there: neutral names", slotOut(), ["file.png"]);
co.slotThrow = false; co.slot = true;
// nothing to hide: AnonymiseFileNames' guard (httpGuards) says so, and the request isn't held back for it
off.add("Early"); C.syncOne("Early"); Anon.settings.store.anonymiseByDefault = false;
co.at.length = 0; fallback = null;
C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "Anna.png", id: "0" }] }));
check("the setting off: a cut renames nothing (the core is told so)", co.at, [["Last", "(as it came)"]]);
Anon.settings.store.anonymiseByDefault = true;
off.add("Guard"); C.syncOne("Guard");
co.at.length = 0; fallback = null; nonce++;
C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "cut, no files", nonce: String(nonce) }));
check("a message without files, AnonymiseFileNames the only protecting plugin: a cut doesn't refuse it", co.at, [["Last", "(as it came)"], ["Ordinary", "(as it came)"]]);
off.delete("Guard"); off.delete("Early"); C.syncOne("Guard"); C.syncOne("Early");
// a request a protecting plugin may block (SilentTyping): "BLOCK" held while it is due
co.blocks.length = 0; fallback = null;
check("a block route: held as blocked while the protecting one is due, then not",
    [C.http("block:POST /channels/:id/typing", "/channels/1/typing", 0, ""), co.blocks], ["", [["Guard", "BLOCK"], ["Ordinary", ""]]]);
co.blockThrow = true; co.blocks.length = 0;
check("... the protecting one fails: blocked", C.http("block:POST /channels/:id/typing", "/channels/1/typing", 0, ""), "BLOCK");
co.blockThrow = false;
co.slot = false; co.at.length = 0; fallback = null; fallbacks = 0;
C.http("req:GET /users/@me", "/users/@me", 0, "");
check("a route without a protecting handler sets none", [co.at, fallbacks], [[["Plain", null]], 0]);
fallbacks = 0; send("hello there");
check("a send sets it only when it changes (slot: neutral, made-up; message: refused, made-up)", fallbacks, 4);

reset();
check("the core refused a call cut off while a protecting plugin was due: the note says why",
    [C.httpCutOff(SEND), C.httpCutOff("req:PATCH /channels/:id/messages/:id"), C.httpCutOff(SLOT), toasts],
    ["", "", "", ["Not sent: the plugins took too long to check it. Try again.", "Edit not saved: the plugins took too long to check it. Try again."]]);

// ---- 4. a protecting plugin's start cut off: started again, once; never left half started -------
// A cut between its start() and "started": the setter of currentPlugin throws there, out of
// syncOne as the uncatchable interrupt would; the core then calls afterInterrupt first thing.
let store, armed = 0;
Object.defineProperty(globalThis.__cinder, "currentPlugin", { configurable: true, get: () => store,
    set: v => { if (v === undefined && armed > 0) { armed--; throw new Error("boom: cut off"); } store = v; } });
const cutStart = () => { armed = 1; try { C.syncOne("Starter"); } catch { } C.afterInterrupt(); };
const run = () => { try { now += 10; C.tick(); } catch { } };
reset();
co.starts = 0; co.ticks = {};
off.delete("Starter"); cutStart();
check("the cut start is not on, yet not given up either", [co.starts, !!T.Starter.started], [1, false]);
nonce++;
check("... meanwhile what it protects is held back: a message refused, typing blocked",
    [C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "hi", nonce: String(nonce) })), C.http("block:POST /channels/:id/typing", "/channels/1/typing", 0, ""), guarded["block:POST /channels/:id/typing"]],
    ["{}", "BLOCK", "block"]);
check("... an edit (its listener is a field) refused too, the upload slot neutral",
    [C.http("req:PATCH /channels/:id/messages/:id", "/channels/1/messages/2", 0, JSON.stringify({ content: "hi" })),
        JSON.parse(C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "Anna.png", id: "0" }] }))).files[0].filename,
        guarded["req:PATCH /channels/:id/messages/:id"]], ["{}", "file.png", "refuse"]);
run(); now += 2500; C.tick();
check("a protecting plugin's start cut off: started again from the next turn, and on; the first start's timer cleared",
    [co.starts, logs.some(([l, t]) => l === "warn" && /Starter: its start was cut off by the time budget; started again/.test(t)), !!T.Starter.started, co.ticks[1], co.ticks[2] > 0],
    [2, true, true, 0, true]);
reset();
off.add("Starter"); C.syncOne("Starter"); off.delete("Starter");
co.starts = 0; co.ticks = {};
cutStart(); armed = 1; run(); C.afterInterrupt(); run(); now += 2500; C.tick();
check("... cut off again: stopped, off as one that failed to start, both starts' timers cleared, and a note says it doesn't protect yet",
    [co.starts, !!T.Starter.started, co.ticks[1], co.ticks[2], toasts.slice(0, 1)], [2, false, 0, 0, ["Starter couldn't start in time, so it doesn't protect starts yet. Switch it off and on."]]);
nonce++;
check("... switched on but not running: its routes stay held back, a notice stays, its page says it",
    [C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "hi", nonce: String(nonce) })), C.http("block:POST /channels/:id/typing", "/channels/1/typing", 0, ""),
        [...notices.values()].some(t => /Starter couldn't start in time, so Cinder holds back what it would check \(starts\)/.test(t)),
        JSON.parse(C.describe()).find(p => p.name === "Starter").notes?.some(n => /^Not running: it couldn't start in time/.test(n))],
    ["{}", "BLOCK", true, true]);
off.add("Starter"); C.syncOne("Starter"); off.delete("Starter"); C.syncOne("Starter");
check("... switched off and on: it starts again, the notice is gone", [co.starts, !!T.Starter.started, notices.size], [3, true, 0]);
off.add("Starter"); C.syncOne("Starter");
// cut off in its clean-up (here: in the log line of a stop that fails), then in afterInterrupt itself
reset(); co.starts = 0; co.ticks = {};
off.delete("Starter"); cutStart();
co.stopFails = 1; logCut = 1;
run();   // (its stop fails; the cut: the log line of that failure throws, out of the clean-up)
C.afterInterrupt(); run();
check("... a cut in the clean-up is noticed: not left starting for good, but off as failed, with the notice",
    [!!T.Starter.started, co.starts, T.Starter.cinderStarting, T.Starter.cinderFailed, [...notices.values()].some(t => t.startsWith("Starter "))], [false, 1, false, true, true]);
off.add("Starter"); C.syncOne("Starter");
reset(); co.starts = 0; co.ticks = {};
off.delete("Starter"); armed = 1; try { C.syncOne("Starter"); } catch { }
logCut = 1; try { C.afterInterrupt(); } catch { }
C.afterInterrupt(); run();
check("... a cut inside afterInterrupt: the next one sets the restart, nothing is lost", [!!T.Starter.started, co.starts], [true, 2]);
off.add("Starter"); C.syncOne("Starter");
delete globalThis.__cinder.currentPlugin; globalThis.__cinder.currentPlugin = undefined;

// ---- 5. a cut before any JavaScript of the call ran: the core's own default ---------------------
// (core/http_guard.h, tested in test/http_guard_test.cpp, from the list cinder.js keeps it)
check("with protecting plugins on, the core knows: a message is refused, the upload slot gets neutral names, typing blocked (no edit check is on)",
    [guarded[SEND], guarded["req:PATCH /channels/:id/messages/:id"], guarded[SLOT], guarded["block:POST /channels/:id/typing"], guarded["req:GET /users/@me"]], ["refuse", undefined, "names", "block", undefined]);
for (const n of ["Early", "Guard", "AnonymiseFileNames"]) { off.add(n); C.syncOne(n); }
check("... with none on, nothing (requests as they come, as without Cinder)", guarded, {});
for (const n of ["Early", "Guard", "AnonymiseFileNames"]) { off.delete(n); C.syncOne(n); }
check("... on again: listed again", [guarded[SEND], guarded[SLOT]], ["refuse", "names"]);

// ---- 3. tried again ----------------------------------------------------------------------------------
reset();
{
    const first = send("oveto");
    const again = send("tried again", true);   // the same message (nonce) once more: "try again"
    check("a refused message tried again: the made-up name, never the original", [first.sent, again.sent], ["{}", "the made-up name"]);
    const next = send("a new one");
    check("a new message (a second Enter): the made-up name of its own upload", next.sent, "the made-up name");
}
const all = logs.filter(([l, t]) => l === "warn").map(([, t]) => t);
check("no request ever went with the original name", all.some(t => /original\.png/.test(t)), false);

done();
