// Node test: cancelling a message on the desktop core at Enter (@api/MessageEvents preSend, ui/composer.cpp).
// The core can't stop a REST request, but its Enter hook can keep a message from being sent with the
// message box as it was. The pre-send listeners run once: at Enter as far as they can, the rest on
// the request, with what the ones at Enter changed already in the body.
// Run: node runtime/test/desktopcancel_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages";
const logs = [], toasts = [];
let now = 1000;
const off = new Set();   // plugins switched off
const settled = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
// The core's waitIO: the thread waits (here really, for ms), and the time goes on meanwhile.
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const waitIO = ms => { const t = Date.now(); Atomics.wait(sleeper, 0, 0, ms); now += Date.now() - t; return false; };
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), log: (l, t) => logs.push([l, String(t)]),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, runJobs: () => globalThis.dc?.jobs?.(), waitIO, toast: m => { toasts.push(String(m)); return true; },
}, { allowErrors: /Listener encountered|listener failed|boom|^preSend: Error\b/ });
check("windows core with its Enter hook: message.cancel", [C.host.has("message.cancel"), C.host.full()], [true, false]);

const calls = [], gates = {};
globalThis.dc = { calls, seen: [], timer: { other: 0, inner: null }, xlate: 0, files: 0, phase: "enter", fguard: { calls: 0, saw: [], gate: true }, late: { calls: 0, thens: 0, saw: [], reject: false, answer: null }, jobs: () => { const D = globalThis.dc; if (D.phase === "request" && D.late.answer) { const a = D.late.answer; D.late.answer = null; a(); } }, gate: name => new Promise((ok, no) => { gates[name] = { ok, no }; }) };
await bundle({ ts: `
    import definePlugin from "@utils/types";
    const D = globalThis.dc;
    export const Replace = definePlugin({ name: "Replace", description: "d", authors: [],
        onBeforeMessageSend(_, m) { D.calls.push("Replace"); m.content = m.content.replace("teh", "the"); } });
    export const Veto = definePlugin({ name: "Veto", description: "d", authors: [],
        onBeforeMessageSend(_, m) { D.calls.push("Veto"); if (m.content.includes("veto")) return { cancel: true }; } });
    export const Silent = definePlugin({ name: "Silent", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) { D.calls.push("Silent"); if (m.content.includes("shh")) o.flags |= 1 << 12; } });
    export const Reply = definePlugin({ name: "Reply", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) { D.calls.push("Reply"); if (m.content.includes("reply") && o.messageReference) o.allowedMentions.repliedUser = false; } });
    export const Later = definePlugin({ name: "Later", description: "d", authors: [],
        onBeforeMessageSend(_, m) { D.calls.push("Later"); if (m.content.includes("async")) return Promise.resolve(); } });
    // (an ordinary one that answers later and costs something each time: a translation; a thenable
    // that settles when asked, as Node can't run promise jobs inside a synchronous call)
    export const Xlate = definePlugin({ name: "Xlate", description: "d", authors: [],
        onBeforeMessageSend(_, m) {
            if (!m.content.includes("xlate")) return;
            D.xlate++;
            return { then(ok) { m.content = m.content.replace("xlate", "translated"); ok(); } };
        } });
    // (one that reads whether the message has files)
    export const Files = definePlugin({ name: "Files", description: "d", authors: [],
        onBeforeMessageSend(_, m, o, p) { if (!m.content.includes("files")) return; D.files++; if (!p.hasAttachments) m.content += " (no files)"; } });
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        onBeforeMessageSend(_, m) { D.calls.push("Guard"); if (m.content.includes("break")) throw new Error("boom"); m.content = m.content.replace("secret", "*****"); } });
    export const GuardB = definePlugin({ name: "GuardB", description: "d", authors: [], protects: "more",
        onBeforeMessageSend(_, m, o) {
            if (m.content.includes("slowb")) D.burn(90);
            if (m.content.includes("cancelb")) return D.gate("b").then(() => ({ cancel: true }));
            if (!m.content.includes("waitb")) return;
            m.content += " [b-half]"; o.flags |= 4;   // on its copies: count only once it finished
            return D.gate("b").then(() => { m.content += " [b]"; });
        } });
    // (a protecting one that looks at the files only after an await, and cancels when there are any)
    export const FileGuard = definePlugin({ name: "FileGuard", description: "d", authors: [], protects: "files",
        onBeforeMessageSend(_, m, o, p) {
            if (!m.content.includes("fguard")) return;
            D.fguard.calls++;
            const wait = D.fguard.gate ? D.gate("fg") : { then(f) { f(); } };
            return { then(ok, no) { wait.then(() => { D.fguard.saw.push(p.hasAttachments); ok(p.hasAttachments ? { cancel: true } : undefined); }, no); } };
        } });
    // (an ordinary one that answers on the request, after an await, and looks at the files then:
    // a thenable that settles when asked there)
    // (its then() counted: called once, whoever waits for it)
    export const LateFiles = definePlugin({ name: "LateFiles", description: "d", authors: [],
        onBeforeMessageSend(_, m, o, p) {
            if (!m.content.includes("lateatt")) return;
            D.late.calls++;
            return { then(ok, no) {
                D.late.thens++;
                // it answers when the request runs the promise jobs (the core's runJobs)
                D.late.answer = () => {
                    D.late.saw.push(p.hasAttachments);
                    if (D.late.reject) return no(new Error("boom"));
                    m.content += p.hasAttachments ? " [files]" : " [none]"; ok();
                };
            } };
        } });
    // (two protecting ones: one that only looks at the files, one that holds a message back)
    export const GuardRead = definePlugin({ name: "GuardRead", description: "d", authors: [], protects: "file checks",
        onBeforeMessageSend(_, m, o, p) { if (m.content.includes("hold")) { D.reads = (D.reads ?? 0) + 1; void p.hasAttachments; } } });
    export const GuardHold = definePlugin({ name: "GuardHold", description: "d", authors: [], protects: "held words",
        onBeforeMessageSend(_, m) { if (m.content.includes("hold back")) return { cancel: true }; } });
    // (a setter whose answer is a promise that fails)
    export const SetRejects = definePlugin({ name: "SetRejects", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) {
            if (!m.content.includes("setrej")) return;
            if (m.content.includes("stickers")) o.stickerIds = []; else o.messageReference = undefined;
            return Promise.reject(new Error("boom"));
        } });
    // (an ordinary one with a real promise that fails after looking at the files)
    export const Rejects = definePlugin({ name: "Rejects", description: "d", authors: [],
        onBeforeMessageSend(_, m, o, p) {
            if (!m.content.includes("rejects")) return;
            return Promise.resolve().then(() => { if (!p.hasAttachments) throw new Error("boom"); });
        } });
    export const GuardLate = definePlugin({ name: "GuardLate", description: "d", authors: [], protects: "keys",
        onBeforeMessageSend(_, m) {
            if (!m.content.includes("key")) return;
            // (thenables that settle when asked: Node can't run its promise jobs inside a synchronous
            // call, the core's runJobs does; the wait itself is MessageEvents' settle)
            if (m.content.includes("keylate")) return D.gate("late").then(() => { m.content = m.content.replace("key", "***"); });
            if (m.content.includes("keyhang")) return { then() { } };   // never answers
            if (m.content.includes("keyfail")) return { then(_, no) { no(new Error("boom")); } };
            return { then(ok) { m.content = m.content.replace("key", "***"); ok(); } };
        } });
    // (one that only looks: what a listener is given, text and flags)
    export const SeeSilent = definePlugin({ name: "SeeSilent", description: "d", authors: [],
        onBeforeMessageSend(_, m, o) { if (m.content.includes("seesil")) D.seen.push([m.content, o.flags & (1 << 12)]); } });
    // (one that makes a message silent the Vencord way: "@silent " in front)
    export const MkSilent = definePlugin({ name: "MkSilent", description: "d", authors: [],
        onBeforeMessageSend(_, m) { if (m.content.includes("mksilent")) m.content = "@silent " + m.content; } });
    // (a protecting check that waits for a timer of its own, or of a shared module, or never answers;
    // one whose timer sends a request itself)
    export const TimerGuard = definePlugin({ name: "TimerGuard", description: "d", authors: [], protects: "timed checks",
        onBeforeMessageSend(_, m) {
            const C = globalThis.__cinder;
            if (m.content.includes("thang")) return { then() { } };
            const set = m.content.includes("tshared") ? C.timers.setTimeout : setTimeout;
            if (!/tguard|tshared|tnest/.test(m.content)) return;
            return { then(ok) {
                set(() => {
                    if (m.content.includes("tnest")) {
                        const t = Date.now();
                        D.timer.inner = [C.http("req:POST /channels/:id/messages", "/channels/1/messages", 0, JSON.stringify({ content: "tguard inner", nonce: "2" })), Date.now() - t];
                    }
                    m.content += " (checked)"; ok();
                }, 300);
            } };
        } });
    // (an ordinary one with a switch for one message, as SilentMessageToggle's auto-disable; a slow one)
    export const Once = definePlugin({ name: "Once", description: "d", authors: [],
        onBeforeMessageSend(_, m) { if (m.content.includes("once") && D.once) { D.once = false; m.content += " [once]"; } if (m.content.includes("slowo")) D.burn(90); } });
    // (nothing of its own: where the tests cut a run off)
    export const Tail = definePlugin({ name: "Tail", description: "d", authors: [], onBeforeMessageSend() { } });
    // (a protecting edit listener)
    export const EditGuard = definePlugin({ name: "EditGuard", description: "d", authors: [], protects: "edits",
        onBeforeMessageEdit(_, __, m) { if (m.content.includes("edbreak")) throw new Error("boom"); } });
` }, { imports: BOOT_IMPORTS });
C.sync();
globalThis.dc.once = true;
globalThis.dc.burn = ms => { now += ms; };
// The core cuts a run off by its time budget: nothing in JS can catch that, so here it is an error
// where step() doesn't catch one, just as the listener of plugin name is due.
const cutAt = async (name, f) => {
    const real = C.startOf, none = () => { };
    process.on("unhandledRejection", none);
    C.startOf = o => { if (o === name) { C.startOf = real; throw new Error("boom"); } return real(o); };
    try { const r = f(); await settled(); return r; } finally { C.startOf = real; process.off("unhandledRejection", none); }
};
const body = (content, extra) => JSON.stringify({ content, tts: false, nonce: "1", ...extra });
const rest = (content, extra, ch = "1") => { const a = C.http(SEND, `/channels/${ch}/messages`, 0, body(content, extra)); return a === "" ? { content } : JSON.parse(a); };
const reset = () => { calls.length = 0; logs.length = 0; toasts.length = 0; };

// ---- cancelled at Enter: kept in the box, nothing sent ------------------------------------------
reset();
check("a listener cancels at Enter: CANCEL (the core keeps the box: text, attachments, reply bar)", C.preSend("please veto this", "1"), "CANCEL");
check("... the protecting one ran first, the ones after the canceller weren't asked", calls, ["Guard", "Replace", "Veto"]);
calls.length = 0;
check("... nothing is left over for a request: it asks them all again, and the cancel refuses it", [C.http(SEND, "/channels/1/messages", 0, body("please veto this")), calls], ["{}", ["Guard", "Replace", "Veto"]]);
// (no Enter run matched: that request ran all of them, as one that never passed Enter would)

// ---- "/..." that isn't Cinder's: a command of Discord or a bot, or sent as a message -------------
reset();
check("\"/...\" at Enter: not cancelled", C.preSend("/gif teh secret", "1"), "");
check("... as a command it is stopped: the protecting listener would change it, and a command is never changed", C.http("req:POST /interactions", "/interactions", 0, JSON.stringify({ type: 2, channel_id: "1", data: { name: "gif", options: [{ type: 3, name: "query", value: "teh secret" }] } })), "{}");
check("... the note says why, and not to try the same text again", toasts, ["Command not sent: Guard (protects secrets) would change what was typed into the command (it goes to the bot as typed). Change the text."]);
check("... sent as a message, it has what the plugins changed", rest("/gif teh secret").content, "/gif the *****");
for (const text of ["/gif cat once", " \n\u3000/gif cat once"]) {
    reset();
    check(`${JSON.stringify(text)} at Enter: only the protecting listeners are asked`, [C.preSend(text, "1"), calls], ["", ["Guard"]]);
    C.http("req:POST /interactions", "/interactions", 0, JSON.stringify({ type: 2, channel_id: "1", data: { name: "gif", options: [{ type: 3, name: "query", value: "cat once" }] } }));
    check("... it was a command: a one-time switch is still there", globalThis.dc.once, true);
}
check("... the next message uses it", [C.preSend("cat once", "1"), rest("cat once").content, globalThis.dc.once], ["", "cat once [once]", false]);
globalThis.dc.once = true; reset();
check("... or \"/...\" sent as a message, on its request", [C.preSend("/nope once", "1"), rest("/nope once").content, globalThis.dc.once], ["", "/nope once [once]", false]);
check("... each listener once", [calls.filter(n => n === "Guard").length, calls.filter(n => n === "Replace").length], [1, 1]);
check("... a protecting listener that fails keeps it in the box", C.preSend("/gif break", "1"), "CANCEL");

// ---- a cancel at Enter says who -------------------------------------------------------------------
reset();
C.preSend("please veto this", "1");
check("cancelled at Enter: the note names the plugin, as on the request", toasts, ["Not sent: Veto cancelled it. Try again."]);
reset();
check("a protecting listener cancels later, in the background: held", C.preSend("cancelb x", "1"), "HOLD");
gates.b.ok(); await settled();
check("... the note names it", toasts, ["Not sent: GuardB cancelled it. Try again."]);

// ---- held for longer than a moment ----------------------------------------------------------------
reset();
C.preSend("keylate moment", "1");
now += 300; C.tick();
check("held for 0.3 s: no note yet", toasts, []);
now += 250; C.tick();
check("... for more than 0.5 s: one", toasts, ["Checking, one moment"]);
C.preSend("keylate moment", "1"); now += 1000; C.tick();
check("... only once", toasts, ["Checking, one moment"]);
gates.late.ok(); await settled();
check("... then through", [toasts.length, C.preSend("keylate moment", "1"), rest("keylate moment").content], [2, "", "***late moment"]);
reset();
C.preSend("keylate quick", "1"); gates.late.ok(); await settled();
now += 1000; C.tick();
check("through before that: only the note that asks for Enter", toasts, ["Checked: press Enter to send"]);
C.preSend("keylate quick", "1"); rest("keylate quick");

// ---- cut off in the background: never held for good -------------------------------------------------
reset();
check("a check in the background", C.preSend("waitb cut", "1"), "HOLD");
await cutAt("FileGuard", () => gates.b.ok());
check("... cut off in the next listener: still held within its 5 s", C.preSend("waitb cut", "1"), "HOLD");
toasts.length = 0;
now += 5000; C.tick(); await settled();
check("... Enter after them: a new check", [C.preSend("waitb cut", "1"), toasts], ["HOLD", ["FileGuard took too long to check the message. Checking it again."]]);
gates.b.ok(); await settled();
check("... which counts", [C.preSend("waitb cut", "1"), rest("waitb cut").content], ["", "waitb cut [b-half] [b]"]);

// ---- cut off at Enter: the note names the slow one --------------------------------------------------
for (const [text, at, name] of [["slowb x", "FileGuard", "GuardB (protects more)"], ["slowo x", "Tail", "Once"], ["quick x", "FileGuard", "FileGuard (protects files)"]]) {
    reset();
    await cutAt(at, () => C.preSend(text, "1"));
    check(`cut off at Enter (${text}): kept in the box, the note names ${name}`, [C.preSendStuck(), toasts], ["true", [`Not sent: ${name} took too long. Try again.`]]);
}

// ---- not cancelled: one run, the request gets what Enter changed ----------------------------------
reset();
check("nothing cancels: sent", C.preSend("teh secret shh reply", "1"), "");
const enterCalls = calls.slice();
calls.length = 0;
const sent = rest("teh secret shh reply", { message_reference: { message_id: "9", channel_id: "1" } });
check("... the text as the listeners at Enter made it", sent.content, "the ***** shh reply");
check("... their other changes too (flags)", sent.flags, 1 << 12);
check("... the listener that needs the reply target ran on the request, with it", sent.allowed_mentions?.replied_user, false);
// Reply asked for the reply target at Enter: its answer there counts only for a message without
// one; every listener still has its say at Enter. On the request Reply is asked again, and the
// ones after it again only as it changed their message (here the mentions)
check("... every listener asked at Enter, past the one that needs the reply target", enterCalls, ["Guard", "Replace", "Veto", "Silent", "Reply", "Later"]);
check("... on the request: it, and the one after it whose message it changed; the others not again", calls, ["Reply", "Later"]);

// ---- each listener once per message, as in Vencord --------------------------------------------
reset();
check("an ordinary listener answers later at Enter (a translation): sent", C.preSend("xlate this", "1"), "");
check("... the request waits for that answer: its change, and it was asked once", [rest("xlate this").content, globalThis.dc.xlate], ["translated this", 1]);
reset();
C.preSend("files none", "1");
check("one that reads whether there are files, a message without: asked once, its answer counts", [rest("files none").content, globalThis.dc.files], ["files none (no files)", 1]);
reset();
C.preSend("files some", "1");
check("... a message with files: asked again on the request, which knows them (Enter couldn't)",
    [rest("files some", { attachments: [{ id: "0", filename: "a.png" }] }).content, globalThis.dc.files], ["files some", 3]);

// (where the core knows at Enter whether the message has files: preSend's third argument)
const withFile = { attachments: [{ id: "0", filename: "a.png" }] };
const filesRun = (atEnter, body) => {
    reset();
    const before = globalThis.dc.files;
    C.preSend("files some", "1", atEnter);
    return [rest("files some", body).content, globalThis.dc.files - before];
};
check("... known at Enter: asked once, with the files", filesRun("1", withFile), ["files some", 1]);
check("... but the files went: asked again", filesRun("1"), ["files some (no files)", 2]);
check("... none at Enter, and the request has some: asked again", filesRun("0", withFile), ["files some", 2]);
check("... none, and there are none: asked once", filesRun("0"), ["files some (no files)", 1]);
{
    reset();
    const was = { ...globalThis.dc.fguard };
    Object.assign(globalThis.dc.fguard, { gate: false, saw: [] });
    check("a protecting listener cancels because of the files: kept in the box at Enter", C.preSend("fguard it", "1", "1"), "CANCEL");
    check("... without files it goes", C.preSend("fguard it", "1", "0"), "");
    Object.assign(globalThis.dc.fguard, was);
    reset();
}

// ---- a request that doesn't match (other text, other channel): everything on the request ---------
reset();
C.preSend("one text", "1");
calls.length = 0;
check("another text on the request: all listeners run there", [rest("another text").content, calls.length], ["another text", 6]);
reset();
C.preSend("same text", "2");
calls.length = 0;
rest("same text");
check("same text, other channel: all listeners run there", calls.length, 6);

// ---- a protecting listener fails at Enter: kept in the box, with a note ---------------------------
reset();
check("a protecting listener fails at Enter: CANCEL", C.preSend("break secret", "1"), "CANCEL");
check("... with a toast", [toasts.length, /Guard.*secrets/.test(toasts[0] ?? "")], [1, true]);

// ---- an ordinary one answers later at Enter: all of them on the request, as before -------------
reset();
check("an async ordinary listener at Enter: sent", C.preSend("async teh", "1"), "");
calls.length = 0;
check("... on the request its answer from Enter counts, it isn't asked again (once per message, as in Vencord)", [rest("async teh").content, calls], ["async the", []]);

// ---- a protecting listener that answers later is waited for at Enter -----------------------------
reset();
check("a protecting async listener finishes at Enter: sent", C.preSend("my key", "1"), "");
calls.length = 0;
check("... with its change, nobody asked twice", [rest("my key").content, calls], ["my ***", []]);
reset();
check("a protecting async listener fails at Enter: CANCEL, kept in the box", C.preSend("keyfail", "1"), "CANCEL");
check("... with a toast", /GuardLate.*keys/.test(toasts[0] ?? ""), true);

// ---- a protecting listener not there in 50 ms: kept in the box at once, the run goes on ----------
// (Phoenix's UI thread never waits longer; Enter again sends what the run did)
reset();
let t0 = Date.now();
check("answers later: HOLD at once (the box kept, held for the check)", C.preSend("keylate x", "1"), "HOLD");
check("... after a short wait only", Date.now() - t0 < 1000, true);
check("... no toast yet", toasts, []);
check("a second Enter meanwhile: kept again, not sent twice", C.preSend("keylate x", "1"), "HOLD");
gates.late.ok(); await settled();
check("through: a toast asks for Enter", toasts.length === 1 && /press Enter/.test(toasts[0]), true);
check("... the others ran in the background", calls.slice(1), ["Replace", "Veto", "Silent", "Reply", "Later"]);
calls.length = 0;
check("Enter again: sent", C.preSend("keylate x", "1"), "");
check("... with what the run did, nobody asked again", [rest("keylate x").content, calls], ["***late x", []]);

// a check that is through counts however long after (the note stays true), until a plugin that ran
// is switched off or on: then it runs again, and the note says so
reset();
C.preSend("keylate z", "1");
gates.late.ok(); await settled();
now += 60000;
calls.length = 0;
check("through, Enter a minute later: sent, not checked again", [C.preSend("keylate z", "1"), calls], ["", []]);
check("... with what the run did", rest("keylate z").content, "***late z");
reset();
C.preSend("keylate w", "1");
gates.late.ok(); await settled();
off.add("Replace"); C.syncOne("Replace"); off.delete("Replace"); C.syncOne("Replace");
toasts.length = 0;
check("through, then a plugin that ran off and on: Enter checks again", C.preSend("keylate w", "1"), "HOLD");
gates.late.ok(); await settled();
check("... and the note says it checked again", toasts, ["Checked again: press Enter to send"]);
C.preSend("keylate w", "1"); rest("keylate w");

reset();
C.preSend("keylate y", "1");
check("other text while it runs: a fresh run, sent", C.preSend("hello", "1"), "");
gates.late.ok(); await settled();
check("... the late answer is dropped (no toast)", toasts, []);
check("... and the old text needs a run of its own", C.preSend("keylate y", "1"), "HOLD");
gates.late.ok(); await settled();
C.preSend("keylate y", "1");   // (sends it: clears the channel's run)

reset();
C.preSend("keylate z", "2");
now += 5000; C.tick(); await settled();
check("not through 5 s after Enter: the not-sent toast, the text stays", toasts.length === 1 && /GuardLate.*keys.*took too long/.test(toasts[0]), true);
gates.late.ok(); await settled();
check("... a later answer changes nothing", toasts.length, 1);
check("... Enter again: a fresh run", C.preSend("keylate z", "2"), "HOLD");
gates.late.no(new Error("boom")); await settled();
check("failed in the background: the not-sent toast", /GuardLate.*keys.*failed/.test(toasts[1] ?? ""), true);

reset();
check("never answers: kept in the box at once", C.preSend("keyhang", "1"), "HOLD");
now += 5000; C.tick(); await settled();
check("... the toast after 5 s", /GuardLate.*keys.*took too long/.test(toasts[0] ?? ""), true);

// ---- a protecting listener switched off while it works in the background: left out, finished or failed
for (const [how, end] of [["fails", g => g.no(new Error("boom"))], ["finishes", g => g.ok()]]) {
    reset();
    const text = `keylate off ${how}`;
    check(`switched off while it works, then ${how}: kept in the box for now`, C.preSend(text, "3"), "HOLD");
    off.add("GuardLate"); C.syncOne("GuardLate");
    end(gates.late); await settled();
    check(`... then ${how}: no not-sent toast, the others ran, Enter asked for`,
        [toasts.some(t => /not sent|GuardLate/.test(t)), toasts.length === 1 && /press Enter/.test(toasts[0])], [false, true]);
    check(`... Enter again: sent, without its change`, [C.preSend(text, "3"), rest(text, undefined, "3").content], ["", text]);
    off.delete("GuardLate"); C.syncOne("GuardLate");
}

// ---- switched off and on while it works in the background: it runs once more, counted once -------
{
    const flip = n => { off.add(n); C.syncOne(n); off.delete(n); C.syncOne(n); };
    for (const [how, end] of [["finishes", g => g.ok()], ["fails", g => g.no(new Error("boom"))]]) {
        reset();
        const text = `keylate again ${how}`;
        check(`off and on while it works, the old run ${how}: kept in the box for now`, C.preSend(text, "3"), "HOLD");
        const old = gates.late;
        flip("GuardLate");
        end(old); await settled();
        check(`... it runs once more (no toast yet)`, [gates.late !== old, toasts], [true, []]);
        gates.late.ok(); await settled();
        check(`... then through: Enter asked for, nothing about a failure`, toasts.length === 1 && /press Enter/.test(toasts[0]), true);
        check(`... Enter again: sent, its change once`, [C.preSend(text, "3"), rest(text, undefined, "3").content], ["", text.replace("key", "***")]);
    }
    // through, then a listener that ran is switched off and on before Enter: a fresh run, never twice
    reset();
    C.preSend("keylate stale", "3");
    gates.late.ok(); await settled();
    flip("GuardLate");
    check("through, then off and on before Enter: a fresh run (kept in the box)", C.preSend("keylate stale", "3"), "HOLD");
    gates.late.ok(); await settled();
    check("... Enter again: sent, its change once", [C.preSend("keylate stale", "3"), rest("keylate stale", undefined, "3").content], ["", "***late stale"]);
}

// ---- guard A done, guard B waits and is switched off: never held or named for B ------------------
{
    reset();
    check("A done, B answers later: kept in the box for now", C.preSend("secret waitb", "4"), "HOLD");
    off.add("GuardB"); C.syncOne("GuardB");
    now += 5000; C.tick(); await settled();
    check("... B switched off, the time runs out: no not-sent toast, Enter asked for", [toasts.some(t => /GuardB|Not sent/.test(t)), toasts.some(t => /press Enter/.test(t))], [false, true]);
    check("... Enter again: sent with A's change, nothing of B's", [C.preSend("secret waitb", "4"), rest("secret waitb", undefined, "4").content], ["", "***** waitb"]);
    off.delete("GuardB"); C.syncOne("GuardB");
    // B switched off, Enter again before its answer or the time limit: it no longer holds the message
    reset();
    check("B answers later: kept in the box", C.preSend("secret waitb now", "4"), "HOLD");
    off.add("GuardB"); C.syncOne("GuardB");
    check("... B switched off, Enter again at once: sent, with A's change only", [C.preSend("secret waitb now", "4"), rest("secret waitb now", undefined, "4").content], ["", "***** waitb now"]);
    check("... no toast (nothing to press Enter for, nothing failed)", toasts, []);
    gates.b.ok(); await settled();
    check("... B's late answer changes nothing", toasts, []);
    off.delete("GuardB"); C.syncOne("GuardB");
    reset();
    C.preSend("secret waitb more", "4");
    const old = gates.b;
    off.add("GuardB"); C.syncOne("GuardB");
    old.ok(); await settled();
    check("B switched off, then finishes: its copies count for nothing, flags included", [C.preSend("secret waitb more", "4"), (() => { const r = rest("secret waitb more", undefined, "4"); return [r.content, r.flags ?? 0]; })()],
        ["", ["***** waitb more", 0]]);
    off.delete("GuardB"); C.syncOne("GuardB");
}

// ---- one that only looks at the files never keeps the others from their say at Enter -----------
for (const order of ["read first", "hold first"]) {
    if (order === "hold first") { off.add("GuardRead"); C.syncOne("GuardRead"); off.delete("GuardRead"); C.syncOne("GuardRead"); }   // (now after GuardHold)
    reset(); dc.reads = 0;
    check(`${order}: a message the other holds back is held at Enter, without files`, C.preSend("please hold back", "10"), "CANCEL");
    check(`${order}: ... the one that looks at the files was asked only if it comes first`, dc.reads, order === "read first" ? 1 : 0);
    dc.reads = 0;
    check(`${order}: one it doesn't hold back is sent`, C.preSend("hold on", "10"), "");
    check(`${order}: ... without files, nobody asked again`, [rest("hold on", undefined, "10").content, dc.reads], ["hold on", 1]);
    C.preSend("hold on", "10");
    check(`${order}: ... with files, only the one that looks at them is asked again`, [rest("hold on", { attachments: [{ id: "0", filename: "a.png" }] }, "10").content, dc.reads], ["hold on", 3]);
}

// ---- tts and flags: Enter knows neither, the request's own stay (with what listeners turned on) --
reset();
check("a text-only listener at Enter: the request's tts and @silent stay", [C.preSend("teh tts", "6"), (r => [r.content, r.tts, r.flags])(rest("teh tts", { tts: true, flags: 4096 }, "6"))], ["", ["the tts", true, 4096]]);
check("... a flag a listener turns on at Enter joins them", [C.preSend("shh tts", "6"), (r => [r.tts, r.flags])(rest("shh tts", { tts: true, flags: 4 }, "6"))], ["", [true, 4 | 4096]]);
C.preSend("keylate tts", "6"); gates.late.ok(); await settled();
check("held for a slow check, sent on the next Enter: tts and @silent stay", [C.preSend("keylate tts", "6"), (r => [r.content, r.tts, r.flags])(rest("keylate tts", { tts: true, flags: 4096 }, "6"))], ["", ["***late tts", true, 4096]]);
check("cancelled at Enter, then sent: the same", [C.preSend("veto tts", "6"), C.preSend("teh tts again", "6"), (r => [r.tts, r.flags])(rest("teh tts again", { tts: true, flags: 4096 }, "6"))], ["CANCEL", "", [true, 4096]]);
dc.xlate = 0;
check("an answer from Enter used on the request: tts and @silent stay, asked once", [C.preSend("xlate tts", "6"), (r => [r.content, r.tts, r.flags])(rest("xlate tts", { tts: true, flags: 4096 }, "6")), dc.xlate], ["", ["translated tts", true, 4096], 1]);

// ---- what only the request knows, read after an await -------------------------------------------
reset();
check("a protecting listener looks at the files after an await: kept in the box meanwhile", C.preSend("fguard pic", "7"), "HOLD");
gates.fg.ok(); await settled();
check("... it saw none (Enter can't know them): checked", [dc.fguard.saw.at(-1), toasts.some(t => /press Enter/.test(t))], [false, true]);
dc.fguard.gate = false;
check("... sent without files: its answer stands, not asked again", [C.preSend("fguard pic", "7"), rest("fguard pic", undefined, "7").content, dc.fguard.calls], ["", "fguard pic", 1]);
dc.fguard.gate = true; C.preSend("fguard pic2", "7"); gates.fg.ok(); await settled();
dc.fguard.gate = false;
const fgBefore = dc.fguard.calls;
C.preSend("fguard pic2", "7");
logs.length = 0;
rest("fguard pic2", { attachments: [{ id: "0", filename: "a.png" }] }, "7");
check("... sent with files: asked again on the request, on the real ones (an answer about none doesn't count)", [dc.fguard.calls - fgBefore, dc.fguard.saw.at(-1)], [1, true]);
check("... its cancel there is logged (this host can't stop a request)", logs.some(([l, t]) => /FileGuard/.test(t)), true);
dc.fguard.gate = true;

reset();
dc.phase = "enter";
check("an ordinary listener that answers on the request: asked at Enter", [C.preSend("lateatt x", "8"), dc.late.calls], ["", 1]);
await settled();
dc.phase = "request";
check("... it looks at the files after an await, on the request: the real ones, asked once, its then() called once", [rest("lateatt x", { attachments: [{ id: "0", filename: "a.png" }] }, "8").content, dc.late.saw, dc.late.calls, dc.late.thens], ["lateatt x [files]", [true], 1, 1]);
dc.phase = "enter"; dc.late.saw.length = 0;
C.preSend("lateatt y", "8"); await settled(); dc.phase = "request";
check("... without files: the same, once", [rest("lateatt y", undefined, "8").content, dc.late.saw, dc.late.calls], ["lateatt y [none]", [false], 2]);
dc.phase = "enter"; dc.late.reject = true;
C.preSend("lateatt z", "8"); await settled(); dc.phase = "request";
check("... failing there: its changes dropped, the message sent, asked once", [rest("lateatt z", undefined, "8").content, dc.late.calls], ["lateatt z", 3]);
dc.phase = "enter"; dc.late.reject = false;
{
    let unhandled = 0;
    const count = () => { unhandled++; };
    process.on("unhandledRejection", count);
    C.preSend("rejects", "9");
    await settled(10);
    check("a real promise that fails after looking at the files: no unhandled rejection", unhandled, 0);
    C.preSend("setrej reply", "9"); C.preSend("setrej stickers", "9");
    await settled(10);
    process.off("unhandledRejection", count);
    check("one that sets the reply target or the stickers and answers with a promise that fails: no unhandled rejection", unhandled, 0);
}

// ---- "@silent ": plugins never see it, at Enter or on the request; the check at Enter holds ----------
// (Phoenix's Enter hook has the text as typed; its request has it without "@silent " and flag 1 << 12)
const SILENT = 1 << 12;
reset();
check("@silent and a slow protecting check: kept in the box, held", C.preSend("@silent keylate s", "11"), "HOLD");
gates.late.ok(); await settled();
check("... through: the note asks for Enter", toasts.some(t => /press Enter/.test(t)), true);
calls.length = 0;
check("... Enter again (the box still has \"@silent \"): sent", C.preSend("@silent keylate s", "11"), "");
{
    const b = body("keylate s", { flags: SILENT }), r = C.http(SEND, "/channels/11/messages", 0, b);
    const a = JSON.parse(r === "" ? b : r);
    check("... the request as Phoenix sends it: the check counts, nobody asked again, silent", [a.content, a.flags, calls], ["***late s", SILENT, []]);
}
reset(); dc.seen.length = 0;
C.preSend("@silent seesil a", "11");
check("a listener at Enter gets the text without \"@silent \", and the flag", dc.seen, [["seesil a", SILENT]]);
dc.seen.length = 0;
rest("seesil b", { flags: SILENT }, "11");
check("... on the request the same", dc.seen, [["seesil b", SILENT]]);
C.preSend("@silent seesil r", "11");
{
    // (should Phoenix keep the prefix after all: it goes back, without a flag Phoenix didn't set)
    const a = rest("@silent seesil r", undefined, "11");
    check("Phoenix kept \"@silent \": the run still counts, the text as typed, no flag added", [a.content, a.flags], ["@silent seesil r", undefined]);
}
C.preSend("mksilent x", "11");
{
    const a = rest("mksilent x", undefined, "11");
    check("a listener that puts \"@silent \" in front at Enter: the flag, not the text", [a.content, a.flags], ["mksilent x", SILENT]);
    const b = rest("mksilent y", undefined, "11");
    check("... on the request the same", [b.content, b.flags], ["mksilent y", SILENT]);
}

// ---- a check that waits for a timer finishes inside the request ---------------------------------
// (the request waits on Phoenix's HTTP thread, holding the JS lock: the JS thread's timers can't run)
reset();
{
    let t = Date.now();
    C.runAs("Replace", () => setTimeout(() => { dc.timer.other++; }, 0));   // another plugin's timer, due
    const a = rest("tguard x");
    check("a protecting check with a 300 ms timer, on the request: done, with its change", a.content, "tguard x (checked)");
    check("... well within the time limit", Date.now() - t < 2000, true);
    check("... another plugin's timer didn't run meanwhile (only the JS thread runs it)", dc.timer.other, 0);
    t = Date.now();
    check("... a timer of a shared module it set: the same", rest("tshared x").content, "tshared x (checked)");
    check("... (quick too)", Date.now() - t < 2000, true);
    C.tick();
    check("the other plugin's timer runs on the JS thread's next tick", dc.timer.other, 1);
    toasts.length = 0;
    const b = rest("tnest x");
    check("a timer of it that sends a request: the outer check finishes", b.content, "tnest x (checked)");
    check("... the inner request doesn't open a second wait: refused at once", [dc.timer.inner?.[0], dc.timer.inner?.[1] < 1000], ["{}", true]);
}

// ---- the request refuses what must not go: "{}", which Discord turns down -----------------------
// (the desktop core can't stop a request, but replaces its body before it is sent)
reset();
check("a protecting listener fails on the request: refused", C.http(SEND, "/channels/1/messages", 0, body("break it")), "{}");
check("... the note says why, as at Enter", toasts, ["Not sent: Guard (protects secrets) failed. Try again."]);
reset();
{
    const t = Date.now();
    check("a protecting listener never answers on the request: refused after its time", C.http(SEND, "/channels/1/messages", 0, body("thang x")), "{}");
    check("... after the 5 s limit, not before", Date.now() - t >= 4900, true);
    check("... the note", toasts, ["Not sent: TimerGuard (protects timed checks) took too long. Try again."]);
}
reset(); dc.fguard.gate = false;
check("a protecting listener cancels on the request (it saw the files): refused", C.http(SEND, "/channels/1/messages", 0, body("fguard pic", { attachments: [{ id: "0", filename: "a.png" }] })), "{}");
check("... the note names it", toasts, ["Not sent: FileGuard cancelled it. Try again."]);
dc.fguard.gate = true;
reset();
check("an ordinary listener cancels on the request: refused, as in Vencord", C.http(SEND, "/channels/1/messages", 0, body("please veto")), "{}");
check("... the note names it", toasts, ["Not sent: Veto cancelled it. Try again."]);
reset();
check("a protecting edit listener fails: the edit refused", C.http("req:PATCH /channels/:id/messages/:id", "/channels/1/messages/2", 0, JSON.stringify({ content: "edbreak" })), "{}");
check("... the note says the edit wasn't saved (Discord answers 200 to {})", toasts, ["Edit not saved: EditGuard (protects edits) failed. Try again."]);
reset();
check("two messages in quick succession, the first refused", C.http(SEND, "/channels/1/messages", 0, body("break one")), "{}");
check("... the second goes, changed as usual", rest("teh second").content, "the second");
check("... one note, for the first", toasts.length, 1);
reset();
check("an ordinary listener that fails on the request: the message goes, without its change", rest("rejects x").content, "rejects x");

// ---- a long message is a message like any other --------------------------------------------------
for (const [name, long] of [["1,400 characters of three bytes", "\u3042".repeat(1400)], ["4,000 of them", "\u3042".repeat(4000)]]) {
    reset();
    check(`${name}: cancelled at Enter`, C.preSend(`${long} veto`, "1"), "CANCEL");
    check("... a protecting listener that fails keeps it in the box", C.preSend(`${long} break`, "1"), "CANCEL");
    reset();
    check("... never asked at Enter, cancelled on the request: refused", C.http(SEND, "/channels/1/messages", 0, body(`${long} veto`)), "{}");
    check("... a protecting listener fails there: refused", C.http(SEND, "/channels/1/messages", 0, body(`${long} break`)), "{}");
    check("... what a protecting listener changes there is what goes out", rest(`${long} secret`).content, `${long} *****`);
}

// ---- the core cut preSend off (over its time): kept in the box only with a protecting listener --
reset();
check("cut off, a protecting listener is on: kept in the box, with a note", [C.preSendStuck(), toasts.length], ["true", 1]);

// ---- __cinder.preSend never throws -------------------------------------------------------------
check("preSend with no text: sent", C.preSend(undefined, "1"), "");

// An unfinished check belongs to the account that started it.
const signIn = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "test" }, guilds: [] } }));
signIn("1");
reset();
check("a pending check on the first account", C.preSend("keylate switch", "61"), "HOLD");
const earlier = gates.late;
signIn("2");
reset();
earlier.ok(); await settled();
check("the old result cannot signal readiness on the new account", [calls, toasts], [[], []]);
check("the second account runs its own check", C.preSend("keylate switch", "61"), "HOLD");
check("a separate check is pending", gates.late !== earlier, true);
gates.late.ok(); await settled();
check("the second result counts", [C.preSend("keylate switch", "61"), rest("keylate switch", undefined, "61").content], ["", "***late switch"]);

done();
