// Node test: answers that come later. On a host
// that can't wait inside a request (Apple's engine runs no jobs while a call is open; Node can't
// either), an http handler's promise makes __cinder.http answer {"pending": n}, and
// __native.httpDone(n, answer) follows exactly once: "", a new body or CANCEL. Messages are answered
// in the order they were sent, a late answer after the time is up is dropped, and a plugin switched
// off while it works is left out. Through MessageEvents (Translate's auto-translate), and
// GifProviderSwitcher's responses.
// Run: node runtime/test/later_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

const SEND = "req:POST /channels/:id/messages", EDIT = "req:PATCH /channels/:id/messages/:id";
const body = content => JSON.stringify({ content, tts: false, nonce: "1" });
const said = text => text === "" ? "(original)" : text === "CANCEL" ? "CANCEL" : JSON.parse(text).content;
const settled = () => new Promise(r => setImmediate(r));
const PHONE = { "message.send": "yes", "http.request": "yes", "http.response": "yes", "gateway.rewrite": "yes", "gateway.events": "yes",
    "fetch": "yes", "toast": "yes", "menu.message": "yes", "slot.message": "yes", "settings.component": "yes" };

let now = 1000;
// Translate and GifProviderSwitcher are switched on for their own parts only: Translate's listener is
// async (a promise even when Auto Translate is off), so it makes every message an answer that comes later.
const toasts = [], answers = [], enabled = new Map([["Translate", false], ["GifProviderSwitcher", false]]), stored = new Map();
const C = bootCinder({
    now: () => now, log: () => { },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "ios", client: "react-native", arch: "arm64", features: PHONE }),
    httpDone: (n, answer) => { answers.push([n, answer]); return true; }, toast: text => { toasts.push(text); return true; },
    pluginEnabled: name => enabled.get(name) ?? true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { without: ["runJobs", "waitIO"], allowErrors: /listener failed/ });
check("a host that can't wait", [C.host.has("wait"), C.host.full()], [false, true]);

// Slow: a message starting with "slow" waits for gate (a promise the test resolves); it can cancel.
// Fast: always there, never async.
const asked = [];
let gate, open, fail;
const newGate = () => { gate = new Promise((r, j) => { open = r; fail = j; }); };
newGate();
globalThis.later = { asked, gate: () => gate };
// One bundle, as in Cinder: one MessageEvents for all of them.
const [{ Slow, Fast }, { default: Translate }, { default: Gifs }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    export const Slow = definePlugin({ name: "Slow", description: "d", authors: [],
        onBeforeMessageSend(_, m) {
            globalThis.later.asked.push("Slow");
            if (!m.content.startsWith("slow")) return;
            return globalThis.later.gate().then(v => { if (v === "cancel") return { cancel: true }; if (v === "odd") { m.content = 10n; return; } m.content += " [slow]"; });
        },
        onBeforeMessageEdit(_, __, m) { if (m.content.startsWith("slow")) return globalThis.later.gate().then(() => { m.content += " [slow edit]"; }); } });
    export const Fast = definePlugin({ name: "Fast", description: "d", authors: [],
        onBeforeMessageSend(_, m) { globalThis.later.asked.push("Fast"); m.content += " [fast]"; } });
` }, "plugins/translate/index.tsx", "plugins/gifProviderSwitcher/index.ts"], { imports: BOOT_IMPORTS });
C.sync();

// ---- nothing async: answered at once, as everywhere --------------------------------------------
check("sync listeners only: the answer at once", said(C.http(SEND, "/channels/1/messages", 0, body("hi"))), "hi [fast]");

// ---- one waits: pending, then httpDone once ----------------------------------------------------
asked.length = 0;
const p1 = C.http(SEND, "/channels/1/messages", 0, body("slow one"));
check("async listener: pending", JSON.parse(p1), { pending: 1 });
check("... the listener after it hasn't run yet", asked, ["Slow"]);
// A message sent after it, with nothing async of its own, waits for it.
const p2 = C.http(SEND, "/channels/1/messages", 0, body("then this"));
check("a message after a pending one is pending too", JSON.parse(p2), { pending: 2 });
// An edit is in the same queue.
const p3 = C.http(EDIT, "/channels/1/messages/9", 0, body("an edit"));
check("an edit after them too", JSON.parse(p3), { pending: 3 });
await settled();
check("nothing answered before the first one is done", answers, []);
open();
await settled();
check("answered in the order they were sent, once each", answers.map(([n, a]) => [n, said(a)]),
    [[1, "slow one [slow] [fast]"], [2, "then this [fast]"], [3, "(original)"]]);   // the edit: nothing changed it
check("the queue is empty again: answered at once", said(C.http(SEND, "/channels/1/messages", 0, body("after"))), "after [fast]");

// ---- too slow: Discord's original, and the late answer dropped -----------------------------------
answers.length = 0; asked.length = 0; newGate();
const p4 = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow too")));
now += 4499; C.tick();
check("not yet at 4.499 s", answers, []);
now += 1; C.tick();
check("at 4.5 s: the original", answers, [[p4.pending, ""]]);
open(); await settled();
check("a late answer is dropped", answers.length, 1);
check("... and once the host had its answer, no other listener started", asked, ["Slow"]);

// ---- cancelled while it works ------------------------------------------------------------------
answers.length = 0; asked.length = 0; newGate();
const p5 = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow, then no")));
open("cancel"); await settled();
check("cancelled later: CANCEL, once", answers, [[p5.pending, "CANCEL"]]);
check("... the listener after it isn't asked", asked, ["Slow"]);

// ---- switched off while it works: its part left out, the others go on ----------------------------
answers.length = 0; newGate();
const p6 = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow off")));
enabled.set("Slow", false); C.syncOne("Slow");
check("Slow stopped", Slow.started, false);
open(); await settled();
check("switched off meanwhile: left out, Fast still in", answers.map(([n, a]) => [n, said(a)]), [[p6.pending, "slow off [fast]"]]);
enabled.set("Slow", true); C.syncOne("Slow");

// ---- a listener that fails: the others go on -----------------------------------------------------
answers.length = 0; newGate();
const p7 = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow fail")));
fail(new Error("no network")); await settled();
check("a failed listener: left out, the others go on", answers.map(([n, a]) => [n, said(a)]), [[p7.pending, "slow fail [fast]"]]);
check("... and no toast: it is a mistake of its own, for the log", toasts, []);
// (a user's plugin that asked for a part of Vencord's that Cinder doesn't have: js/cinder/standin.js)
answers.length = 0; newGate();
const lacking = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow lacks")));
fail(C.refusal({ name: "ColorPicker", words: "Vencord's ColorPicker" })); await settled();
check("one that asked for a part that isn't there: the same", answers.map(([n, a]) => [n, said(a)]), [[lacking.pending, "slow lacks [fast]"]]);
check("... and whoever sent the message is told", toasts, ["Sent without Slow: Cinder doesn't have ColorPicker."]);
answers.length = 0; newGate();
const odd = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow odd")));
open("odd"); await settled();
check("one that left something that no request can have: the same", answers.map(([n, a]) => [n, said(a)]), [[odd.pending, "slow odd [fast]"]]);

// Slow was switched off and on above, so it now runs after Fast.
// ---- never before the host has the number ----------------------------------------------------------
// The host learns n from http()'s answer, so httpDone(n) must not come while http() still runs: not
// for a promise that is already done, not for a thenable that calls back at once.
answers.length = 0;
gate = { then(ok) { ok(); return this; } };   // Slow returns gate.then(...): this thenable again
const p8 = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow at once")));
check("a thenable that answers at once: still pending, nothing answered during http()", [typeof p8.pending, answers], ["number", []]);
await settled();
check("... answered right after, once", answers.map(([n, a]) => [n, said(a)]), [[p8.pending, "slow at once [fast] [slow]"]]);
answers.length = 0;
gate = Promise.resolve();
const p9 = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("slow done")));
check("a promise already done: nothing answered during http()", answers, []);
await settled();
check("... answered after", answers.map(([n, a]) => [n, said(a)]), [[p9.pending, "slow done [fast] [slow]"]]);
check("Fast ran under its own plugin", Fast.started, true);

// ---- Translate: auto-translate before sending ------------------------------------------------
{
    answers.length = 0;
    enabled.set("Slow", false); enabled.set("Fast", false); enabled.set("Translate", true); C.sync();
    let reply;
    globalThis.fetch = (url) => new Promise(r => { reply = () => r({ ok: true, status: 200, json: async () => ({ sourceLanguage: "en", translation: "bonjour" }), text: async () => "" }); });
    Translate.settings.store.autoTranslate = true;
    const p = JSON.parse(C.http(SEND, "/channels/1/messages", 0, body("hello")));
    check("Translate: pending while it translates", typeof p.pending, "number");
    await settled();
    check("Translate: it asked Google", typeof reply, "function");
    reply?.(); for (let i = 0; i < 5; i++) await settled();
    check("Translate: the translated message, once", answers.map(([n, a]) => [n, said(a)]), [[p.pending, "bonjour"]]);
    Translate.settings.store.autoTranslate = false;
    enabled.set("Translate", false); enabled.set("GifProviderSwitcher", true); C.sync();
}

// ---- GifProviderSwitcher: a response answered later ----------------------------------------------
{
    answers.length = 0;
    Gifs.settings.store.provider = "tenor";
    let reply;
    globalThis.fetch = () => new Promise(r => { reply = () => r({ ok: true, status: 200, json: async () => ({ results: [] }) }); });
    const p = JSON.parse(C.http("res:GET /gifs/search", "/gifs/search?q=dog", 200, '[{"id":"giphy"}]'));
    check("gifs: pending while Tenor answers", typeof p.pending, "number");
    await settled(); reply(); await settled(); await settled();
    check("gifs: Tenor's answer, once", answers.map(([n, a]) => [n, JSON.parse(a)]), [[p.pending, []]]);
    enabled.set("GifProviderSwitcher", false); C.sync();
}

// A request that finishes checking after an account switch cannot use the
// next account's one-shot choice, even with the same channel and nonce.
{
    const finished = [];
    let release;
    globalThis.sendGate = new Promise(resolve => { release = resolve; });
    const D = bootCinder({
        now: () => 1000, pluginEnabled: () => true,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "ios", client: "react-native", arch: "arm64", features: { ...PHONE, "slot.chatbar": "yes" } }),
        httpDone: (n, answer) => { finished.push([n, answer]); return true; },
    }, { without: ["runJobs", "waitIO"] });
    const [, { default: Silent }] = await bundle([{ ts: `
        import definePlugin from "@utils/types";
        export default definePlugin({ name: "CheckFirst", description: "d", authors: [], protects: "messages",
            onBeforeMessageSend(_, message) { if (message.content === "first") return globalThis.sendGate; } });
    ` }, "plugins/silentMessageToggle/index.tsx"], { imports: BOOT_IMPORTS });
    D.sync();
    const login = id => D.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "test" }, guilds: [] } }));
    login("1");
    const toggle = () => Silent.chatBarButton.render({ isMainChat: true, channel: { id: "1" } }).props.onClick();
    toggle();
    const { pending } = JSON.parse(D.http(SEND, "/channels/1/messages", 0, body("first")));
    check("first request waits for the check", typeof pending, "number");
    const queued = JSON.parse(D.http(SEND, "/channels/1/messages", 0, body("queued"))).pending;
    login("2");
    toggle();
    release();
    await settled();
    check("neither earlier send can reach the new account", finished, [[pending, "CANCEL"], [queued, "CANCEL"]]);
    const next = D.http(SEND, "/channels/1/messages", 0, body("next"));
    check("the second account still sends silently", JSON.parse(next || "{}").flags, 1 << 12);
}

// ---- a host that can neither wait nor answer later -----------------------------------------------
{
    const logs = [];
    const D = bootCinder({ now: () => 1000, log: (l, t) => logs.push([l, t]), pluginEnabled: () => true }, { without: ["runJobs", "waitIO"] });
    const [{ Slow2 }] = await bundle([{ ts: `
        import definePlugin from "@utils/types";
        export const Slow2 = definePlugin({ name: "Slow2", description: "d", authors: [], onBeforeMessageSend(_, m) { return Promise.resolve().then(() => { m.content += "!"; }); } });
    ` }], { imports: BOOT_IMPORTS });
    D.sync();
    check("neither: the original", D.http(SEND, "/channels/1/messages", 0, body("x")), "");
    check("neither: said once", logs.filter(([l, t]) => l === "warn" && /answer that comes later/.test(t)).length, 1);
    check("neither: Slow2 is there", Slow2.started, true);
}

done();
