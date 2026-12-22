// Node test: a file name AnonymiseFileNames made up never goes back to the original, on the desktop
// core (it waits inside a request, refuses what must not go, and sends __native.httpFallback when
// the call is cut off: core/js.cpp cinder_js_http). With a cancel, a failure, a listener that is too
// slow, the order the other way round, a call cut off (JavaScript busy), and a retry.
// Run: node runtime/test/cutoff_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages", SLOT = "req:POST /channels/:id/attachments";
const logs = [], toasts = [];
let now = 1000, fallback = null, fallbacks = 0;
const off = new Set(["Starter"]);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const waitIO = ms => { const t = Date.now(); Atomics.wait(sleeper, 0, 0, ms); now += Date.now() - t; return false; };
const stored = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), log: (l, t) => logs.push([l, String(t)]),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, runJobs: () => { }, waitIO, toast: m => { toasts.push(String(m)); return true; },
    httpFallback: t => { fallback = String(t); fallbacks++; },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /Listener encountered|listener failed|boom/ });

// (what the core would send were the call cut off right where a plugin runs: P.at)
globalThis.co = { at: [], starts: 0, cutStart: 0 };
const [T, { default: Anon }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    const P = globalThis.co;
    const mark = (who, m) => { if (m.includes("cut")) P.at.push([who, P.read()]); };
    // (listed before AnonymiseFileNames: its handler runs first)
    export const Early = definePlugin({ name: "Early", description: "d", authors: [], protects: "early",
        httpRequest: {
            "POST /channels/:id/messages"(body) { if (body.content.includes("early")) return globalThis.__cinder.CANCEL; },
            "POST /channels/:id/attachments"() { if (P.slot) P.at.push(["Early", P.raw()]); },
        } });
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        onBeforeMessageSend(_, m) {
            mark("Guard", m.content);
            if (m.content.includes("pthrow")) throw new Error("boom");
            if (m.content.includes("pveto")) return { cancel: true };
            if (m.content.includes("pslow")) return new Promise(() => { });
        } });
    export const Ordinary = definePlugin({ name: "Ordinary", description: "d", authors: [],
        onBeforeMessageSend(_, m) {
            mark("Ordinary", m.content);
            if (m.content.includes("othrow")) throw new Error("boom");
            if (m.content.includes("oveto")) return { cancel: true };
            if (m.content.includes("oslow")) return new Promise(() => { });
            m.content += " [o]";
        } });
    // (a protecting plugin whose start is cut off: the core calls afterInterrupt before the next call;
    // here it is called from inside start(), where the cut would have been)
    export const Starter = definePlugin({ name: "Starter", description: "d", authors: [], protects: "starts",
        start() { P.starts++; if (P.cutStart > 0) { P.cutStart--; globalThis.__cinder.afterInterrupt(); } } });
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
reset();
co.cutStart = 1; co.starts = 0;
off.delete("Starter"); C.syncOne("Starter");
now += 10; C.tick();
check("a protecting plugin's start cut off: started again from the next turn, and on",
    [co.starts, logs.some(([l, t]) => l === "warn" && /Starter: its start was cut off by the time budget; started again/.test(t)), !!T.Starter.started], [2, true, true]);
reset();
off.add("Starter"); C.syncOne("Starter"); off.delete("Starter");
co.cutStart = 2; co.starts = 0;
C.syncOne("Starter"); now += 10; C.tick(); now += 10; C.tick();
check("... cut off again: stopped, off as one that failed to start, and a note says it doesn't protect yet",
    [co.starts, !!T.Starter.started, toasts], [2, false, ["Starter couldn't start in time, so it doesn't protect starts yet. Switch it off and on."]]);
off.add("Starter"); C.syncOne("Starter"); off.delete("Starter"); C.syncOne("Starter");
check("... switched off and on: it starts again", [co.starts, !!T.Starter.started], [3, true]);
off.add("Starter"); C.syncOne("Starter");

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
