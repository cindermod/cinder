// Node test: what a request answers when a plugin fails or runs out of time (js/cinder.js "answers
// that come later"). A timeout or a failing plugin only undoes that plugin's own changes; what
// finished plugins changed stays. A cancel that finished stands. The upload slot and the message
// name a file the same way. Plugins that protect something (definePlugin({ protects })) run first,
// and where the host can stop a request it is not sent without them.
// The three review cases on #268 come first, then one check per rule.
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
}, { without: ["runJobs", "waitIO"], allowErrors: /listener failed|Listener encountered|http (req|block):|boom/ });
check("a host that answers later", [C.host.has("wait"), C.host.full()], [false, true]);

const gates = {};
const gate = name => new Promise((ok, no) => { gates[name] = { ok, no }; });
globalThis.priv = { gate, asked: [], seen: [] };
const [tests, { default: Anon }, { default: Translate }, { default: Typing }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    const P = globalThis.priv;
    // A raw handler that edits the body in place and answers later (review case 3).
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
    // An ordinary raw handler that stays pending (the recheck), and a protecting raw handler.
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
    export const GuardB = definePlugin({ name: "GuardB", description: "d", authors: [], protects: "more secrets",
        onBeforeMessageSend(_, m) { P.asked.push("GuardB"); if (m.content.includes("waitb")) return P.gate("guardb").then(() => { m.content += " [b]"; }); } });
    // Changes everything it may, then waits; and one after it that writes down what it got.
    export const Sticky = definePlugin({ name: "Sticky", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) {
            if (!m.content.includes("sticky")) return;
            m.content += " [sticky]"; m.tts = true; o.flags |= 4096;
            o.stickerIds = [...o.stickerIds ?? [], "666"]; o.messageReference = { channelId: "9", messageId: "9" };
            o.allowedMentions.parse.push("everyone"); o.allowedMentions.repliedUser = false;
            return P.gate("sticky");
        } });
    export const Peek = definePlugin({ name: "Peek", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) { P.seen.push(JSON.parse(JSON.stringify({ m, o }))); } });
    export const Mentions = definePlugin({ name: "Mentions", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) {
            if (!m.content.includes("mention")) return;
            o.allowedMentions.parse.push("everyone");
            o.stickerIds?.push("999");
            throw new Error("boom");
        } });
    // One handler tries to change what the next is told.
    export const PathA = definePlugin({ name: "PathA", description: "d", authors: [],
        httpRequest: { "POST /channels/:id/messages"(body, info) { try { info.path = "/channels/666/messages"; info.progress = () => { }; } catch { } } } });
    export const PathB = definePlugin({ name: "PathB", description: "d", authors: [],
        httpRequest: { "POST /channels/:id/messages"(body, info) { P.seen.push(info.path, typeof info.progress); } } });
    export const EditGuard = definePlugin({ name: "EditGuard", description: "d", authors: [], protects: "edits",
        onBeforeMessageEdit(_, __, m) { m.content = m.content.replace("secret", "*****"); } });
    export const Canceller = definePlugin({ name: "Canceller", description: "d", authors: [],
        onBeforeMessageSend(_, m) { if (m.content.includes("veto")) return { cancel: true }; } });
` }, "plugins/anonymiseFileNames/index.ts", "plugins/translate/index.tsx", "plugins/silentTyping/index.tsx"], { imports: BOOT_IMPORTS });
const { Raw, First, Second, Third, Slowpoke, Guard } = tests;
const ALL = ["Raw", "First", "Second", "Third", "Slowpoke", "Guard", "GuardB", "Sticky", "Peek", "Mentions", "PathA", "PathB", "EditGuard", "ORaw", "PRaw", "Canceller", "Translate", "AnonymiseFileNames", "SilentTyping"];
const only = (...names) => { for (const k of ALL) enabled.set(k, names.includes(k)); C.sync(); };
const reset = () => { answers.length = 0; toasts.length = 0; warns.length = 0; priv.asked.length = 0; priv.seen.length = 0; };
const msg = (content, extra) => JSON.stringify({ content, tts: false, nonce: "1", ...extra });
let nonces = 100;   // (a message of its own each time: a new nonce; the same nonce is the same message tried again)
const pend = text => { const v = JSON.parse(text); if (typeof v?.pending !== "number") throw new Error(`not pending: ${text}`); return v.pending; };
const timeout = () => { now += 4500; C.tick(); };

// ---- case 1: AnonymiseFileNames, then a stalled Auto Translate runs into the time limit ----------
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
    check("case 1: the upload slot asks for photo.png", slot.files.map(f => f.filename), ["photo.png"]);
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("caption", { attachments: [{ id: "0", filename: "original.png", uploaded_filename: "u/photo.png" }] })));
    await settled();
    timeout();
    check("case 1: one answer at 4.5 s", answers.length, 1);
    const a = parse(answers[0][1]);
    check("case 1: the message still names photo.png, untranslated", [a.attachments?.[0]?.filename, a.content], ["photo.png", "caption"]);
    check("case 1: original.png is nowhere in it", answers[0][1].includes("original.png"), false);
    late?.(); await settled();
    check("case 1: the late translation is dropped, exactly one answer", answers.length, 1);
    Translate.settings.store.autoTranslate = false;
}

// ---- case 3: a raw handler edits the body in place, answers later, and is switched off ---------
{
    only("Raw", "Third"); reset();
    const n = pend(C.http(SEND, "/channels/1/messages", 0, msg("raw x")));
    enabled.set("Raw", false); C.syncOne("Raw");
    gates.raw?.ok(); await settled();
    check("case 3: the switched-off handler's in-place edit is gone, the enabled listener's stays",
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
    // O pending at the limit: P stays (the ordinary raw handler stalls before the guard's turn)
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
    // ... and the same when it fails after that: left out, not a failed protection (no CANCEL)
    await row("P raw switched off while pending, then fails", ["PRaw", "Third"], "late 1234",
        async () => { off("PRaw")(); gates.praw.no(new Error("boom")); }, "late 1234 [3]");
    await row("P listener switched off while pending, then fails", ["Guard", "Third"], "guard late secret",
        async () => { off("Guard")(); gates.guard.no(new Error("boom")); }, "guard late secret [3]");
    await row("P listener switched off and fails, after O listener finished: O's change stays", ["Guard", "Second", "Third"], "guard late secret slow",
        async () => { gates.guard.ok(); await settled(); gates.second.ok(); await settled(); }, "guard late ***** slow [half] [2] [3]");
    // Every column, switched off (or off and on again) while it waits, and then: it finishes, it
    // fails, or it never answers (the time limit). The rule: never out without a protecting plugin
    // that is on, never held (or blamed) for one that is off. Off: left out. Off and on: its work
    // from before counts for nothing, it runs once more under its new start.
    const on = n => () => { enabled.set(n, true); C.syncOne(n); };
    const columns = [
        // name, plugins, text, gate, [off: sent], [off and on: after its new run, at the limit]
        ["P raw", ["PRaw", "Third"], "late 1234", "praw", ["late 1234 [3]", "(original)"], ["late #### [3]", "CANCEL"]],
        ["P listener", ["Guard", "Third"], "guard late secret", "guard", ["guard late secret [3]", "(original)"], ["guard late ***** [3]", "CANCEL"]],
        ["O raw", ["Guard", "ORaw", "Third"], "guard secret oraw", "oraw", ["guard ***** oraw [3]", "guard ***** oraw"], ["guard ***** oraw [oraw] [3]", "guard ***** oraw"]],
        ["O listener", ["Guard", "Second", "Third"], "guard secret slow", "second", ["guard ***** slow [3]", "guard ***** slow"], ["guard ***** slow [half] [2] [3]", "guard ***** slow"]],
    ];
    const owner = { praw: "PRaw", guard: "Guard", oraw: "ORaw", second: "Second" };
    for (const [col, plugins, text, g, [offSent, offLimit], [againSent, againLimit]] of columns) {
        const n = owner[g];
        await row(`${col} switched off while waiting, then finishes`, plugins, text, async () => { off(n)(); gates[g].ok(); }, offSent);
        await row(`${col} switched off while waiting, then fails`, plugins, text, async () => { off(n)(); gates[g].no(new Error("boom")); }, offSent);
        await row(`${col} switched off while waiting, never answers`, plugins, text, async () => { off(n)(); }, offLimit);
        for (const [how, end] of [["finishes", x => x.ok()], ["fails", x => x.no(new Error("boom"))], ["cancels", x => x.ok("cancel")]]) {
            await row(`${col} switched off and on while waiting, old run ${how}: runs again`, plugins, text,
                async () => { const old = gates[g]; off(n)(); on(n)(); end(old); await settled(); if (gates[g] !== old) gates[g].ok(); }, againSent);   // (not run again: the row fails)
        }
        await row(`${col} switched off and on while waiting, old run ${"never answers"}`, plugins, text, async () => { off(n)(); on(n)(); }, againLimit);
        await row(`${col} switched off and on while waiting, old run finishes, new one never answers`, plugins, text,
            async () => { const old = gates[g]; off(n)(); on(n)(); old.ok(); }, againLimit);
    }
    // Guard A done, guard B waiting and switched off: at the limit not cancelled, and B not named
    await row("P listener A done, P listener B switched off while waiting: sent at the limit", ["Guard", "GuardB", "Third"], "guard secret waitb",
        async () => { off("GuardB")(); }, "guard ***** waitb");
    check("table: ... no toast naming B", toasts.some(t => /GuardB/.test(t)), false);
    await row("P listener A done, P listener B waiting and on: CANCEL at the limit", ["Guard", "GuardB", "Third"], "guard secret waitb", null, "CANCEL");
    check("table: ... and B is named", toasts.some(t => /GuardB/.test(t)), true);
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

// ---- two uploads of the same file name in one channel: each message keeps its own slot's name -------
{
    only("AnonymiseFileNames"); reset();
    Anon.settings.store.anonymiseByDefault = true;
    Anon.settings.store.method = 0;   // Random: each upload its own name
    const RES = "res:POST /channels/:id/attachments";
    const slot = () => parse(C.http(SLOT, "/channels/1/attachments", 0, JSON.stringify({ files: [{ filename: "image.png", id: "0" }] }))).files[0].filename;
    const answer = up => C.http(RES, "/channels/1/attachments", 200, JSON.stringify({ attachments: [{ id: 0, upload_url: "https://x", upload_filename: up }] }));
    const send = up => parse(C.http(SEND, "/channels/1/messages", 0, msg("", { nonce: String(nonces++), attachments: [{ id: "0", filename: "image.png", uploaded_filename: up }] })))?.attachments?.[0]?.filename;
    // Discord's answers out of order, upload names that carry the file name (Discord's form)
    const a = slot(), b = slot();
    answer(`u/2/${b}`); answer(`u/1/${a}`);
    Anon.settings.store.anonymiseByDefault = false;
    const sb = send(`u/2/${b}`), sa = send(`u/1/${a}`);   // the second upload's message first
    check("same name twice in one channel: each message names its own upload's file", [sa === a, sb === b, a !== b], [true, true, true]);
    Anon.settings.store.anonymiseByDefault = true;
    // upload names that don't carry it: tied by Discord's answer to each slot request
    const c = slot(); answer("u/opaque-1");
    const d = slot(); answer("u/opaque-2");
    check("... also when Discord's upload name doesn't carry it", [send("u/opaque-2") === d, send("u/opaque-1") === c, c !== d], [true, true, true]);
    // no answer seen (a host without response hooks): the upload name ends with what the slot asked
    const e = slot(), f = slot();
    check("... also without Discord's answers", [send(`u/9/${f}`) === f, send(`u/8/${e}`) === e], [true, true]);
    Anon.settings.store.method = 1;
}

// ---- what a listener may change is a copy: undoing a failed one leaves the body as it was --------
{
    only("Mentions"); reset();
    const body = { content: "mention", allowed_mentions: { parse: ["users"], replied_user: true }, sticker_ids: ["1"] };
    const got = parse(C.http(SEND, "/channels/1/messages", 0, JSON.stringify(body)));
    check("a failed listener's push into allowed_mentions.parse and sticker_ids is undone",
        got === "(original)" ? [body.allowed_mentions.parse, body.sticker_ids] : [got.allowed_mentions?.parse, got.sticker_ids], [["users"], ["1"]]);
    only();
}

// ---- a protecting listener isn't owed a request it leaves alone (an edit without text) ---------
{
    only("EditGuard"); reset();
    const EDIT = "req:PATCH /channels/:id/messages/:id";
    check("an edit of the flags only, a protecting edit listener on: sent as it came", C.http(EDIT, "/channels/1/messages/2", 0, '{"flags":4}'), "");
    check("... an edit with text: its change", parse(C.http(EDIT, "/channels/1/messages/2", 0, '{"content":"a secret"}')).content, "a *****");
    check("... no toast", toasts, []);
    only();
}

// ---- one handler can't change what the next is told (info) --------------------------------------
{
    only("PathA", "PathB"); reset();
    C.http(SEND, "/channels/1/messages", 0, msg("x"));
    check("a handler can't change the path or the callbacks the next one gets", priv.seen, ["/channels/1/messages", "function"]);
    only();
}

// ---- what a listener changes stays with it until it finished: switched off while waiting, the next
// listener gets the message as it was (every field), and so does the request ------------------------
{
    for (const [how, end] of [["off", () => { enabled.set("Sticky", false); C.syncOne("Sticky"); }],
        ["off and on", () => { enabled.set("Sticky", false); C.syncOne("Sticky"); enabled.set("Sticky", true); C.syncOne("Sticky"); }]]) {
        only(); only("Sticky", "Peek"); reset();   // (Sticky before Peek)
        const body = { content: "sticky", tts: false, nonce: "1", sticker_ids: ["1"], message_reference: { channel_id: "1", message_id: "2" },
            allowed_mentions: { parse: ["users"], replied_user: true } };
        const n = pend(C.http(SEND, "/channels/1/messages", 0, JSON.stringify(body)));
        await settled();
        const old = gates.sticky;
        end();
        old.ok(); await settled();
        if (how === "off and on") { gates.sticky.ok(); await settled(); }
        const seen = priv.seen[0];
        const want = how === "off"
            ? { content: "sticky", tts: false, flags: 0, stickerIds: ["1"], ref: "2", parse: ["users"], repliedUser: true }
            : { content: "sticky [sticky]", tts: true, flags: 4096, stickerIds: ["1", "666"], ref: "9", parse: ["users", "everyone"], repliedUser: false };
        check(`Sticky switched ${how} while waiting: what the next listener gets`,
            seen && { content: seen.m.content, tts: seen.m.tts, flags: seen.o.flags, stickerIds: seen.o.stickerIds, ref: seen.o.messageReference?.messageId,
                parse: seen.o.allowedMentions.parse, repliedUser: seen.o.allowedMentions.repliedUser }, want);
        const got = answers.find(a => a[0] === n)?.[1];
        const out = got === "" ? body : JSON.parse(got);
        check(`... and what is sent`, [out.content, out.tts, out.flags ?? 0, out.allowed_mentions?.parse],
            how === "off" ? ["sticky", false, 0, ["users"]] : ["sticky [sticky]", true, 4096, ["users", "everyone"]]);
    }
}

// ---- AnonymiseFileNames: the name of its own upload slot, in every shape a host sends -----------
{
    only("AnonymiseFileNames"); reset();
    Anon.settings.store.anonymiseByDefault = true;
    Anon.settings.store.method = 0;   // Random
    const RES = "res:POST /channels/:id/attachments";
    const slots = (ch, files) => { const r = parse(C.http(SLOT, `/channels/${ch}/attachments`, 0, JSON.stringify({ files }))); return (r === "(original)" ? files : r.files).map(f => f.filename); };
    const answer = (ch, list) => C.http(RES, `/channels/${ch}/attachments`, 200, JSON.stringify({ attachments: list }));
    const send = (ch, atts, nonce = String(nonces++)) => (parse(C.http(SEND, `/channels/${ch}/messages`, 0, msg("", { nonce, attachments: atts })))?.attachments ?? []).map(a => a.filename);
    // file endings: only known ones (fileTypes_test.mjs); the rest is name
    {
        const names = ["Contract v1.2 Anna Svensson", "backup.tar.gz", ".anna", "photo.JPEG", "db.sqlite3", "notes.longending", "plain", ".note", "Arztbrief 03.12.24"];
        const got = slots(90, names.map((filename, i) => ({ id: String(i), filename })));
        const ending = f => f.replace(/^[0-9bdfhjkmnpqrstvwxz]+/, "");
        check("endings: only real ones stay (no '.2 Anna Svensson', no '.anna')", got.map(ending), ["", ".tar.gz", "", ".JPEG", ".sqlite3", "", "", "", ""]);
        check("... and nothing of the names is left", got.some(f => /Anna|Svensson|anna|Contract|longending|backup|notes|note|Arztbrief|03\.12/.test(f)), false);
        const [dot] = slots(93, [{ id: "0", filename: "SPOILER_.note" }]);
        check("... a marked dotfile: the mark stays, the name goes", [dot.startsWith("SPOILER_"), /note/.test(dot)], [true, false]);
    }
    // spoilers: Discord marks them by the file name's prefix "SPOILER_", in the upload and in the
    // message; a made-up name keeps it, in both, on every try, and the message's own name decides
    {
        const [up] = slots(91, [{ id: "0", filename: "SPOILER_cat.png" }]);
        check("spoiler: the upload's made-up name keeps the mark", [up.startsWith("SPOILER_"), up.includes("cat"), up.endsWith(".png")], [true, false, true]);
        answer(91, [{ id: 0, upload_url: "https://x", upload_filename: `u/${up}` }]);
        const nonce = String(nonces++);
        const first = send(91, [{ id: "0", filename: "SPOILER_cat.png", uploaded_filename: `u/${up}` }], nonce);
        check("... the message names it the same, marked", first, [up]);
        check("... tried again: the same", send(91, [{ id: "0", filename: "SPOILER_cat.png", uploaded_filename: `u/${up}` }], nonce), [up]);
        const [p2] = slots(92, [{ id: "0", filename: "SPOILER_dog.png" }]);
        check("... a phone host (no uploaded_filename): marked in the message too", send(92, [{ id: "0", filename: "SPOILER_dog.png" }]), [p2]);
        const [p3] = slots(93, [{ id: "0", filename: "fox.png" }]);
        check("... marked only after the upload began: the message's name decides", send(93, [{ id: "0", filename: "SPOILER_fox.png" }]), ["SPOILER_" + p3]);
        const [p4] = slots(94, [{ id: "0", filename: "SPOILER_owl.png" }]);
        check("... unmarked after the upload began: not marked", send(94, [{ id: "0", filename: "owl.png" }]), [p4.slice("SPOILER_".length)]);
        const [none] = send(95, [{ id: "0", filename: "SPOILER_bee.png" }]);
        check("... a file with no upload slot of ours (renamed by hand): marked", [none.startsWith("SPOILER_"), none.includes("bee")], [true, false]);
        Anon.settings.store.method = 1;   // Consistent
        const [c] = slots(96, [{ id: "0", filename: "SPOILER_ant.png" }]);
        check("... the consistent name keeps it as well", c, "SPOILER_" + Anon.settings.store.consistent + ".png");
        Anon.settings.store.method = 0;
    }
    // two uploads of the same file at once, the first with the setting off, the second with it on;
    // Discord's answers (upload names with no ending) come later, in either order: each message
    // with the second upload's name gets a made-up name, never the plain one
    for (const order of [[0, 1], [1, 0]]) {
        const ch = 97 + order[0];
        Anon.settings.store.anonymiseByDefault = false;
        const [plain] = slots(ch, [{ id: "0", filename: "cat.png" }]);
        Anon.settings.store.anonymiseByDefault = true;
        const [madeUp] = slots(ch, [{ id: "0", filename: "cat.png" }]);
        const ups = [`u/opaque-a${ch}`, `u/opaque-b${ch}`];
        for (const k of order) answer(ch, [{ id: 0, upload_url: "https://x", upload_filename: ups[k] }]);
        const sendB = () => { const n = send(ch, [{ id: "0", filename: "cat.png", uploaded_filename: ups[1] }]); return n.length ? n : ["cat.png"]; };   // unchanged: the plain name
        const got = [sendB(), sendB()].flat();
        check(`answers in the order ${order}: the protected upload's messages are not sent under the plain name`, [plain, got.map(n => n === "cat.png")], ["cat.png", [false, false]]);
        check("... but under the made-up name", got, [madeUp, madeUp]);
    }
    // two different files uploaded at once, both with id 0, answers that name neither, in either
    // order, the setting on or off: each message keeps a name of its own file, also when tried again
    for (const on of [true, false]) for (const order of [[0, 1], [1, 0]]) {
        const ch = (on ? 80 : 84) + order[0];
        Anon.settings.store.anonymiseByDefault = on;
        const files = ["SPOILER_memo.txt", "photo.png"];
        const made = files.map(filename => slots(ch, [{ id: "0", filename }])[0]);
        const ups = [`u/none-a${ch}`, `u/none-b${ch}`];
        for (const k of order) answer(ch, [{ id: 0, upload_url: "https://x", upload_filename: ups[k] }]);
        const sendOne = (k, nonce) => { const n = send(ch, [{ id: "0", filename: files[k], uploaded_filename: ups[k] }], nonce); return n.length ? n[0] : files[k]; };
        const got = [sendOne(0, `m${ch}`), sendOne(1, `p${ch}`)];
        const again = [sendOne(0, `m${ch}`), sendOne(1, `p${ch}`)];
        const what = `two files at once, answers naming neither, in the order ${order}, setting ${on ? "on" : "off"}`;
        check(`${what}: each keeps a name of its own`, [got, again], [on ? made : files, on ? made : files]);
    }
    Anon.settings.store.anonymiseByDefault = true;
    // a phone host: the message names the file by id and file name only, after Discord's answer and
    // a settings change
    const [p1] = slots(5, [{ id: "0", filename: "cat.jpg" }]);
    answer(5, [{ id: 0, upload_url: "https://x", upload_filename: "u/opaque" }]);
    Anon.settings.store.anonymiseByDefault = false;
    check("phone shape (no uploaded_filename), after the answer and a settings change: the slot's name", send(5, [{ id: "0", filename: "cat.jpg" }]), [p1]);
    check("... sent again (a new message, no new upload): the slot's name", send(5, [{ id: "0", filename: "cat.jpg" }]), [p1]);
    Anon.settings.store.anonymiseByDefault = true;
    // a retried upload: the abandoned slot's name is never used
    const [gone] = slots(6, [{ id: "0", filename: "dog.png" }]);
    const [retry] = slots(6, [{ id: "0", filename: "dog.png" }]);
    check("a retried upload: the message takes the retry's name, not the abandoned one's", [send(6, [{ id: "0", filename: "dog.png" }], "dog")[0] === retry, gone !== retry], [true, true]);
    check("... the message tried again (same nonce): the same name", send(6, [{ id: "0", filename: "dog.png" }], "dog"), [retry]);
    // an upload made with the setting off and abandoned, the setting on, the file again: the message
    // and every try of it after that keep the made-up name, never the original
    Anon.settings.store.anonymiseByDefault = false;
    slots(10, [{ id: "0", filename: "pic.png" }]);
    Anon.settings.store.anonymiseByDefault = true;
    const [made] = slots(10, [{ id: "0", filename: "pic.png" }]);
    const tries = [1, 2, 3].map(() => send(10, [{ id: "0", filename: "pic.png" }], "pic")[0]);
    check("abandoned plain upload, made-up retry: every try of the message keeps the made-up name", tries, [made, made, made]);
    check("... a new message of that file (no new upload): the made-up one too, never the abandoned original", send(10, [{ id: "0", filename: "pic.png" }])[0] === made, true);
    // two ids, the same file name, named in reverse order
    const [a0, a1] = slots(7, [{ id: "0", filename: "image.png" }, { id: "1", filename: "image.png" }]);
    check("two ids with the same file name, in reverse order: each its own", send(7, [{ id: "1", filename: "image.png" }, { id: "0", filename: "image.png" }]), [a1, a0]);
    const [b0, b1] = slots(8, [{ id: "0", filename: "image.png" }, { id: "1", filename: "image.png" }]);
    answer(8, [{ id: 1, upload_filename: "u/x1" }, { id: 0, upload_filename: "u/x0" }]);
    // the limit: two uploads waiting with the same id and file name, a host without upload names. A
    // retry can't be told apart from a second upload: the newest slot first. Each message still gets
    // a slot's anonymised name, never the original.
    const [c1, c2] = [...slots(9, [{ id: "0", filename: "same.png" }]), ...slots(9, [{ id: "0", filename: "same.png" }])];
    const got9 = [...send(9, [{ id: "0", filename: "same.png" }]), ...send(9, [{ id: "0", filename: "same.png" }])];
    check("same id and file name twice, no upload names: both slots' names, never the original", [got9.slice().sort().join(), got9.includes("same.png")], [[c1, c2].sort().join(), false]);
    check("... with Discord's upload names, in reverse order", send(8, [{ id: "1", filename: "image.png", uploaded_filename: "u/x1" }, { id: "0", filename: "image.png", uploaded_filename: "u/x0" }]), [b1, b0]);
    Anon.settings.store.method = 1;
}

// ---- case 2: a host that can't wait or answer later: the answer is final at once -----------------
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
    check("case 2: answered at once with the original", D.http(SEND, "/channels/1/messages", 0, msg("x")), "");
    release(); await settled();
    check("case 2: once answered, the listener after it never starts", order, ["AsyncOne"]);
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
    check("desktop: a protecting plugin that fails: refused (body {}: Discord turns it down, nothing of it leaves)", D.http(SEND, "/channels/1/messages", 0, msg("guard x")), "{}");
    check("desktop: ... and logged", logs.some(([l, t]) => l === "warn" && /Guard2.*refused.*protects secrets/.test(t)), true);
    check("desktop: ... once, for what happened", logs.filter(([l, t]) => l === "warn" && /Guard2/.test(t)).map(([, t]) => /failed/.test(t)), [true]);
}

// ---- the desktop core: a protecting plugin switched off while it waits, then failing: left out ----
{
    const logs = [], on = new Set(["Pre", "OffFail", "After", "RawOff"]);
    const D = bootCinder({ now: () => 1000, log: (l, t) => logs.push([l, t]), pluginEnabled: n => on.has(n) },
        { allowErrors: /Listener encountered|listener failed|boom|http req:/ });
    // thenables: the core's runJobs / waitIO run promise jobs inside the wait, Node's can't
    globalThis.priv4 = { off: n => { on.delete(n); globalThis.__cinder.syncOne(n); } };
    await bundle([{ ts: `
        import definePlugin from "@utils/types";
        const P = globalThis.priv4;
        export const Pre = definePlugin({ name: "Pre", description: "d", authors: [], onBeforeMessageSend(_, m) { m.content += " [pre]"; } });
        export const OffFail = definePlugin({ name: "OffFail", description: "d", authors: [], protects: "secrets",
            onBeforeMessageSend(_, m) {
                if (!m.content.startsWith("off")) return;
                m.content += " [half]";
                return { then(_ok, no) { P.off("OffFail"); no(new Error("boom")); } };
            } });
        export const After = definePlugin({ name: "After", description: "d", authors: [], onBeforeMessageSend(_, m) { m.content += " [after]"; } });
        export const RawOff = definePlugin({ name: "RawOff", description: "d", authors: [], protects: "numbers",
            httpRequest: { "POST /channels/:id/messages"(body) {
                if (!body.content.startsWith("raw")) return;
                body.content += " [rawhalf]";
                return { then(_ok, no) { P.off("RawOff"); no(new Error("boom")); } };
            } } });
    ` }], { imports: BOOT_IMPORTS });
    D.sync();
    const content = t => t === "" ? "(original)" : JSON.parse(t).content;
    check("desktop: a protecting listener switched off while it waits, then failing: its change dropped, the others stay",
        content(D.http(SEND, "/channels/1/messages", 0, msg("off x"))), "off x [pre] [after]");
    check("desktop: ... not a failed protection", logs.some(([l, t]) => l === "warn" && /OffFail.*protects/.test(t)), false);
    on.add("OffFail"); D.syncOne("OffFail"); logs.length = 0;
    check("desktop: a protecting raw handler switched off while it waits, then failing: left out",
        content(D.http(SEND, "/channels/1/messages", 0, msg("raw x"))), "raw x [pre] [after]");
    check("desktop: ... not a failed protection", logs.some(([l, t]) => l === "warn" && /RawOff.*protects/.test(t)), false);
}

done();
