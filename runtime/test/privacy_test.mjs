// Node test: what a request answers when a plugin fails or runs out of time (js/cinder.js "answers
// that come later"). A timeout or a failing plugin only undoes that plugin's own changes; what
// finished plugins changed stays. A cancel that finished stands. The upload slot and the message
// name a file the same way. Plugins that protect something (definePlugin({ protects })) run first,
// and where the host can stop a request it is not sent without them.
// The reviewer's three cases on #268 (review 6451369027) come first, then one check per rule.
// Run: node runtime/test/privacy_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

const SEND = "req:POST /channels/:id/messages", SLOT = "req:POST /channels/:id/attachments";
const settled = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const PHONE = { "message.send": "yes", "http.request": "yes", "http.response": "yes", "http.block": "yes", "gateway.rewrite": "yes",
    "gateway.events": "yes", "fetch": "yes", "toast": "yes", "menu.message": "yes", "slot.message": "yes", "settings.component": "yes" };
const parse = a => a === "" ? "(original)" : a === "CANCEL" ? "CANCEL" : JSON.parse(a);

let now = 1000;
const answers = [], toasts = [], warns = [], stored = new Map();
const enabled = new Map([["Translate", false], ["AnonymiseFileNames", false], ["NoTrack", false], ["SilentTyping", false]]);
const C = bootCinder({
    now: () => now,
    log: (l, t) => { if (l === "warn") warns.push(String(t)); },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "ios", client: "react-native", arch: "arm64", features: PHONE }),
    httpDone: (n, answer) => { answers.push([n, answer]); return true; },
    toast: (m) => { toasts.push(String(m)); return true; },
    pluginEnabled: name => enabled.get(name) ?? false,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { without: ["runJobs", "waitIO"], allowErrors: /listener failed|Listener encountered|http (req|block):/ });
check("a host that answers later", [C.host.has("wait"), C.host.full()], [false, true]);

const gates = {};
const gate = name => new Promise((ok, no) => { gates[name] = { ok, no }; });
globalThis.priv = { gate, asked: [] };
const [tests, { default: Anon }, { default: Translate }, { default: Typing }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    const P = globalThis.priv;
    // A raw handler that edits the body in place and answers later (the reviewer's third case).
    export const Raw = definePlugin({ name: "Raw", description: "d", authors: [],
        httpRequest: { "POST /channels/:id/messages"(body) { if (!body.content.startsWith("raw")) return; body.content += " [raw]"; return P.gate("raw"); } } });
    // Pre-send listeners: First (sync, always), Second (async when the text says so), Third (sync).
    export const First = definePlugin({ name: "First", description: "d", authors: [],
        onBeforeMessageSend(_, m) { P.asked.push("First"); if (m.content.startsWith("first")) return P.gate("first").then(() => { m.content += " [first]"; }); m.content += " [1]"; } });
    export const Second = definePlugin({ name: "Second", description: "d", authors: [],
        onBeforeMessageSend(_, m) {
            P.asked.push("Second");
            if (!/slow|fail|stop/.test(m.content)) return;
            m.content += " [half]";   // what it changed before it ran out of time: must not go out
            return P.gate("second").then(v => { if (v === "cancel") return { cancel: true }; m.content += " [2]"; });
        } });
    export const Third = definePlugin({ name: "Third", description: "d", authors: [],
        onBeforeMessageSend(_, m) { P.asked.push("Third"); m.content += " [3]"; } });
    // A plugin that protects something, listed after a slow one: it runs first anyway.
    export const Slowpoke = definePlugin({ name: "Slowpoke", description: "d", authors: [],
        onBeforeMessageSend(_, m) { P.asked.push("Slowpoke"); if (m.content.startsWith("guard")) return P.gate("slowpoke").then(() => { m.content += " [slowpoke]"; }); } });
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        onBeforeMessageSend(_, m) {
            P.asked.push("Guard");
            if (!m.content.startsWith("guard")) return;
            if (m.content.includes("throw")) throw new Error("boom");
            if (m.content.includes("late")) return P.gate("guard").then(() => { m.content = m.content.replace("secret", "*****"); });
            m.content = m.content.replace("secret", "*****");
        } });
    // An ordinary raw handler that stays pending (the reviewer's recheck), and a protecting raw handler.
    export const ORaw = definePlugin({ name: "ORaw", description: "d", authors: [],
        httpRequest: { "POST /channels/:id/messages"(body) { if (body.content.includes("oraw")) return P.gate("oraw").then(() => ({ ...body, content: body.content + " [oraw]" })); } } });
    export const PRaw = definePlugin({ name: "PRaw", description: "d", authors: [], protects: "numbers",
        httpRequest: { "POST /channels/:id/messages"(body) {
            if (!body.content.includes("1234")) return;
            if (body.content.includes("throw")) throw new Error("boom");
            const out = { ...body, content: body.content.replace("1234", "####") };
            if (body.content.includes("late")) return P.gate("praw").then(v => v === "cancel" ? globalThis.__cinder.CANCEL : out);
            return out;
        } } });
    export const Canceller = definePlugin({ name: "Canceller", description: "d", authors: [],
        onBeforeMessageSend(_, m) { if (m.content.includes("veto")) return { cancel: true }; } });
` }, "plugins/anonymiseFileNames/index.ts", "plugins/translate/index.tsx", "plugins/silentTyping/index.tsx"], { imports: BOOT_IMPORTS });
const { Raw, First, Second, Third, Slowpoke, Guard } = tests;
const ALL = ["Raw", "First", "Second", "Third", "Slowpoke", "Guard", "ORaw", "PRaw", "Canceller", "Translate", "AnonymiseFileNames", "SilentTyping"];
const only = (...names) => { for (const k of ALL) enabled.set(k, names.includes(k)); C.sync(); };
const reset = () => { answers.length = 0; toasts.length = 0; warns.length = 0; priv.asked.length = 0; };
const msg = (content, extra) => JSON.stringify({ content, tts: false, nonce: "1", ...extra });
const pend = text => { const v = JSON.parse(text); if (typeof v?.pending !== "number") throw new Error(`not pending: ${text}`); return v.pending; };
const timeout = () => { now += 4500; C.tick(); };

// ---- The reviewer 1: AnonymiseFileNames, then a stalled Auto Translate runs into the time limit ---------
{
    only("AnonymiseFileNames", "Translate");
    Anon.settings.store.anonymiseByDefault = true;
    Anon.settings.store.method = 1;   // Consistent
    Anon.settings.store.consistent = "photo";
    Translate.settings.store.autoTranslate = true;
    let late;
    globalThis.fetch = () => new Promise(r => { late = () => r({ ok: true, status: 200, json: async () => ({ sourceLanguage: "en", translation: "légende" }), text: async () => "" }); });
    reset();
    const slot = parse(C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "original.png", file_size: 3, id: "0" }] })));
    check("the reviewer 1: the upload slot asks for photo.png", slot.files.map(f => f.filename), ["photo.png"]);
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("caption", { attachments: [{ id: "0", filename: "original.png", uploaded_filename: "u/photo.png" }] })));
    await settled();
    timeout();
    check("the reviewer 1: one answer at 4.5 s", answers.length, 1);
    const a = parse(answers[0][1]);
    check("the reviewer 1: the message still names photo.png, untranslated", [a.attachments?.[0]?.filename, a.content], ["photo.png", "caption"]);
    check("the reviewer 1: original.png is nowhere in it", answers[0][1].includes("original.png"), false);
    late?.(); await settled();
    check("the reviewer 1: the late translation is dropped, exactly one answer", answers.length, 1);
    Translate.settings.store.autoTranslate = false;
}

// ---- The reviewer 3: a raw handler edits the body in place, answers later, and is switched off --------
{
    only("Raw", "Third"); reset();
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("raw x")));
    enabled.set("Raw", false); C.syncOne("Raw");
    gates.raw?.ok(); await settled();
    check("the reviewer 3: the switched-off handler's in-place edit is gone, the enabled listener's stays",
        answers.map(([k, t]) => [k, parse(t).content]), [[n, "raw x [3]"]]);
}

// ---- 1. a timeout or a failure only undoes that plugin's own changes -----------------------------
{
    only(); only("First", "Second", "Third"); reset();   // (all off first: started in this order)
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("slow x")));
    await settled();
    timeout();
    check("1: timeout: what the finished listener did stays, the slow one's half change doesn't",
        answers.map(([k, t]) => [k, parse(t).content]), [[n, "slow x [1]"]]);
    check("1: ... and the one after it never started", priv.asked, ["First", "Second"]);
    gates.second?.ok(); await settled();
    check("1: ... its late answer is dropped", answers.length, 1);

    reset();
    const m = pend(C.http(SEND, "/channels/1/messages", 0, msg("fail x")));
    await settled();
    gates.second?.no(new Error("no network")); await settled();
    check("1: failure: the failed listener's changes undone, the others' kept, the rest go on",
        answers.map(([k, t]) => [k, parse(t).content]), [[m, "fail x [1] [3]"]]);

    // the first listener itself is the slow one: nothing finished, so the original
    reset();
    const o = pend(C.http(SEND, "/channels/1/messages", 0, msg("first x")));
    await settled(); timeout();
    check("1: nothing finished before the time ran out: the original", answers, [[o, ""]]);
    gates.first?.ok(); await settled();
}

// ---- 2. a cancel that finished stands ------------------------------------------------------------
{
    only("First", "Second", "Third"); reset();
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("stop x")));
    await settled();
    gates.second?.ok("cancel"); await settled();
    timeout(); await settled();
    check("2: cancelled after another listener changed it: CANCEL, once, also after the time limit", answers, [[n, "CANCEL"]]);
}

// ---- 3. the upload slot and the message name a file the same way -------------------------------
{
    only("AnonymiseFileNames"); reset();
    Anon.settings.store.anonymiseByDefault = true;
    const slot = parse(C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "cat.jpg", id: "0" }] })));
    Anon.settings.store.anonymiseByDefault = false;   // switched off between the slot and the message
    const sent = parse(C.http(SEND, "/channels/1/messages", 0, msg("", { attachments: [{ id: "0", filename: "cat.jpg" }] })));
    check("3: the message names the file as its slot did, though the setting changed in between",
        [slot.files[0].filename, sent.attachments?.[0]?.filename], ["photo.jpg", "photo.jpg"]);
    Anon.settings.store.anonymiseByDefault = true;
}

// ---- 4. plugins that protect something ------------------------------------------------------------
{
    only("Slowpoke", "Guard"); reset();
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("guard my secret")));
    check("4: the protecting plugin runs first, before the slow one listed before it", priv.asked, ["Guard", "Slowpoke"]);
    await settled(); timeout();
    check("4: the slow one runs out of time: the protected text still goes out", answers.map(([k, t]) => [k, parse(t).content]), [[n, "guard my *****"]]);
    gates.slowpoke?.ok(); await settled();

    reset();
    check("4: a protecting plugin that fails: not sent (CANCEL), the message stays in the box",
        C.http(SEND, "/channels/1/messages", 0, msg("guard throw secret")), "CANCEL");
    check("4: ... with a short note", [toasts.length, /Guard.*secrets/.test(toasts[0] ?? "")], [1, true]);

    reset();
    const k = pend(C.http(SEND, "/channels/1/messages", 0, msg("guard late secret")));
    await settled(); timeout();
    check("4: a protecting plugin that runs out of time: CANCEL, not the original", answers, [[k, "CANCEL"]]);
    check("4: ... with a note", toasts.length, 1);
    gates.guard?.ok(); await settled();
    check("4: ... and its late answer changes nothing", answers.length, 1);

    // a protecting plugin failing on another request (NoTrack on /science): dropped, but no toast
    reset();
    const was = Guard.httpRequest;
    Guard.httpRequest = { "POST /science"() { throw new Error("boom"); } };
    only(); only("Guard");
    check("4: a protecting handler that fails on another request: CANCEL", C.http("req:POST /science", "/science", 0, '{"events":[1]}'), "CANCEL");
    check("4: ... without a toast (only messages show one)", toasts, []);
    Guard.httpRequest = was;

    // SilentTyping's block fails: the typing request is blocked anyway
    only("SilentTyping"); reset();
    Typing.settings.store.isEnabled = true;
    const real = Typing.httpBlock["POST /channels/:id/typing"];
    Typing.httpBlock["POST /channels/:id/typing"] = () => { throw new Error("boom"); };
    check("4: a protecting block that fails: blocked", C.http("block:POST /channels/:id/typing", "/channels/1/typing", 0, ""), "BLOCK");
    Typing.httpBlock["POST /channels/:id/typing"] = real;
}

// ---- the whole table: protecting (P) and ordinary (O) handlers, raw and listener, each done,
// pending at the time limit, failed, cancelled or switched off meanwhile -------------------------
{
    const content = a => a === "" ? "(original)" : a === "CANCEL" ? "CANCEL" : JSON.parse(a).content;
    const row = async (name, enable, text, act, want) => {
        only(); only(...enable); reset();
        const out = C.http(SEND, "/channels/1/messages", 0, msg(text));
        let got;
        if (out === "" || out === "CANCEL" || !JSON.parse(out).pending) got = content(out);
        else {
            await settled();
            await act?.();
            await settled();
            if (!answers.length) { timeout(); await settled(); }
            got = answers.length === 1 ? content(answers[0][1]) : `(${answers.length} answers)`;
            for (const g of Object.values(gates)) g.ok?.(); await settled();
            if (answers.length > 1) got += ` (+${answers.length - 1} late)`;
        }
        check(`table: ${name}`, got, want);
    };
    const off = n => () => { enabled.set(n, false); C.syncOne(n); };
    // all done
    await row("P raw + P listener + O raw + O listener, all done", ["PRaw", "Guard", "ORaw", "Third"], "guard secret 1234 oraw",
        () => gates.oraw.ok(), "guard ***** #### oraw [oraw] [3]");
    // O pending at the limit: P stays (the reviewer: the ordinary raw handler stalls before the guard's turn)
    await row("O raw pending, P listener done: P's change goes out", ["ORaw", "Guard"], "guard secret oraw", null, "guard ***** oraw");
    await row("O listener pending, P raw done", ["PRaw", "Second"], "1234 slow", null, "#### slow");
    // O failed: P and the other O stay
    await row("O listener failed, P listener done", ["Guard", "Second", "Third"], "guard secret fail",
        () => gates.second.no(new Error("x")), "guard ***** fail [3]");
    // P pending or failed: never without it
    await row("P listener pending at the limit, O raw pending too", ["Guard", "ORaw"], "guard late secret oraw", null, "CANCEL");
    await row("P raw pending at the limit", ["PRaw", "Third"], "late 1234", null, "CANCEL");
    await row("P raw failed", ["PRaw", "Third"], "throw 1234", null, "CANCEL");
    await row("P listener failed", ["Guard", "Third"], "guard throw secret", null, "CANCEL");
    // P switched off while it worked: the user's choice, the others go on
    await row("P raw switched off while pending", ["PRaw", "Third"], "late 1234",
        async () => { off("PRaw")(); gates.praw.ok(); }, "late 1234 [3]");
    await row("P listener switched off while pending", ["Guard", "Third"], "guard late secret",
        async () => { off("Guard")(); gates.guard.ok(); }, "guard late secret [3]");
    // O switched off while pending: dropped
    await row("O raw switched off while pending, P done", ["Guard", "ORaw", "Third"], "guard secret oraw",
        async () => { off("ORaw")(); gates.oraw.ok(); }, "guard ***** oraw [3]");
    // cancelled
    await row("O cancels after P is done", ["Guard", "Canceller"], "guard secret veto", null, "CANCEL");
    await row("P raw cancels (late)", ["PRaw", "Third"], "late 1234", () => gates.praw.ok("cancel"), "CANCEL");
    // nothing protecting, nothing finished: the original
    await row("only O raw, pending at the limit", ["ORaw"], "oraw", null, "(original)");
}

// ---- two uploads waiting at once, in two channels: each keeps its own name ----------------------
{
    only("AnonymiseFileNames"); reset();
    Anon.settings.store.anonymiseByDefault = true;
    Anon.settings.store.method = 0;   // Random: each file its own name
    const slot = ch => parse(C.http(SLOT, `/channels/${ch}/attachments`, 0, JSON.stringify({ files: [{ filename: "me.png", id: "0" }] }))).files[0].filename;
    const a = slot("1"), b = slot("2");
    Anon.settings.store.anonymiseByDefault = false;
    const sent = ch => parse(C.http(SEND, `/channels/${ch}/messages`, 0, msg("", { attachments: [{ id: "0", filename: "me.png" }] }))).attachments?.[0]?.filename;
    const sa = sent("1"), sb = sent("2");
    check("overlap: each message names its file as its own slot did", [sa === a, sb === b, sa !== "me.png", sb !== "me.png"], [true, true, true, true]);
    Anon.settings.store.anonymiseByDefault = true;
    Anon.settings.store.method = 1;
}

// ---- The reviewer 2: a host that can't wait or answer later: the answer is final at once ----------------
{
    const logs = [];
    const D = bootCinder({ now: () => 1000, log: (l, t) => logs.push([l, t]), pluginEnabled: n => n === "AsyncOne" || n === "Next" },
        { without: ["runJobs", "waitIO", "httpDone"] });
    const order = [];
    let release;
    globalThis.priv2 = { order, gate: () => new Promise(r => { release = r; }) };
    await bundle([{ ts: `
        import definePlugin from "@utils/types";
        export const AsyncOne = definePlugin({ name: "AsyncOne", description: "d", authors: [], onBeforeMessageSend(_, m) { globalThis.priv2.order.push("AsyncOne"); return globalThis.priv2.gate().then(() => { m.content += "!"; }); } });
        export const Next = definePlugin({ name: "Next", description: "d", authors: [], onBeforeMessageSend() { globalThis.priv2.order.push("Next"); } });
    ` }], { imports: BOOT_IMPORTS });
    D.sync();
    check("the reviewer 2: answered at once with the original", D.http(SEND, "/channels/1/messages", 0, msg("x")), "");
    release(); await settled();
    check("the reviewer 2: once answered, the listener after it never starts", order, ["AsyncOne"]);
}

// ---- the desktop core (it waits inside the request, can't cancel): the same rules ----------------
{
    const logs = [];
    const D = bootCinder({ now: () => 1000, log: (l, t) => logs.push([l, t]), pluginEnabled: n => ["Pre", "Breaks", "After", "Guard2"].includes(n) },
        { allowErrors: /Listener encountered|boom/ });
    await bundle([{ ts: `
        import definePlugin from "@utils/types";
        export const Pre = definePlugin({ name: "Pre", description: "d", authors: [], onBeforeMessageSend(_, m) { m.content += " [pre]"; } });
        export const Breaks = definePlugin({ name: "Breaks", description: "d", authors: [],
            onBeforeMessageSend(_, m) { if (m.content.startsWith("break")) { m.content += " [half]"; throw new Error("boom"); } } });
        export const After = definePlugin({ name: "After", description: "d", authors: [], onBeforeMessageSend(_, m) { m.content += " [after]"; } });
        export const Guard2 = definePlugin({ name: "Guard2", description: "d", authors: [], protects: "secrets",
            onBeforeMessageSend(_, m) { if (m.content.startsWith("guard")) throw new Error("boom"); } });
    ` }], { imports: BOOT_IMPORTS });
    D.sync();
    const content = t => t === "" ? "(original)" : JSON.parse(t).content;
    check("desktop: a failing listener loses only its own changes", content(D.http(SEND, "/channels/1/messages", 0, msg("break x"))), "break x [pre] [after]");
    logs.length = 0;
    check("desktop: a protecting plugin that fails: sent as today (no cancel here)", content(D.http(SEND, "/channels/1/messages", 0, msg("guard x"))), "guard x [pre] [after]");
    check("desktop: ... and logged", logs.some(([l, t]) => l === "warn" && /Guard2.*can't stop a request yet.*protects secrets/.test(t)), true);
}

done();
