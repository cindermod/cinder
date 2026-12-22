// Node test: a file name AnonymiseFileNames made up never goes back to the original, on the desktop
// core (it waits inside a request, refuses what must not go, and sends __native.httpFallback when
// the call is cut off: core/js.cpp cinder_js_http). With a cancel, a failure, a listener that is too
// slow, the order the other way round, a call cut off (JavaScript busy), and a retry.
// Run: node runtime/test/cutoff_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages", SLOT = "req:POST /channels/:id/attachments";
const logs = [], toasts = [];
let now = 1000, fallback = null;
const off = new Set();
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const waitIO = ms => { const t = Date.now(); Atomics.wait(sleeper, 0, 0, ms); now += Date.now() - t; return false; };
const stored = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), log: (l, t) => logs.push([l, String(t)]),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, runJobs: () => { }, waitIO, toast: m => { toasts.push(String(m)); return true; },
    httpFallback: t => { fallback = String(t); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /Listener encountered|listener failed|boom/ });

// (what the core would send were the call cut off right where a plugin runs: P.at)
globalThis.co = { at: [] };
const [, { default: Anon }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    const P = globalThis.co;
    const mark = (who, m) => { if (m.includes("cut")) P.at.push([who, P.read()]); };
    // (listed before AnonymiseFileNames: its handler runs first)
    export const Early = definePlugin({ name: "Early", description: "d", authors: [], protects: "early",
        httpRequest: { "POST /channels/:id/messages"(body) { if (body.content.includes("early")) return "CANCEL"; } } });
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
    export const Last = definePlugin({ name: "Last", description: "d", authors: [],
        httpRequest: { "POST /channels/:id/messages"(body) { mark("Last", body.content); } } });
` }, "plugins/anonymiseFileNames/index.ts"], { imports: BOOT_IMPORTS });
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
    co.at, [["Guard", "{}"], ["Ordinary", "made.png"], ["Last", "made.png"]]);
check("... before any handler ran: refused", (() => { fallback = null; C.http(SEND, "/channels/1/messages", 0, "{\"content\":\"x\"}"); return fallback !== null; })(), true);
off.add("Guard"); off.add("Early"); C.syncOne("Guard"); C.syncOne("Early");
send("cut");
check("only AnonymiseFileNames protecting: cut off after it, the made-up name", co.at, [["Ordinary", "made.png"], ["Last", "made.png"]]);
off.delete("Guard"); off.delete("Early"); C.syncOne("Guard"); C.syncOne("Early");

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
