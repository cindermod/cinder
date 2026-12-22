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
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), log: (l, t) => logs.push([l, String(t)]),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, toast: m => { toasts.push(String(m)); return true; },
}, { allowErrors: /Listener encountered|boom/ });
check("windows core with its Enter hook: message.cancel", [C.host.has("message.cancel"), C.host.full()], [true, false]);

const calls = [], gates = {};
globalThis.dc = { calls, xlate: 0, files: 0, gate: name => new Promise((ok, no) => { gates[name] = { ok, no }; }) };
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
            if (!m.content.includes("waitb")) return;
            m.content += " [b-half]"; o.flags |= 4;   // on its copies: count only once it finished
            return D.gate("b").then(() => { m.content += " [b]"; });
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
` }, { imports: BOOT_IMPORTS });
C.sync();
const body = (content, extra) => JSON.stringify({ content, tts: false, nonce: "1", ...extra });
const rest = (content, extra, ch = "1") => { const a = C.http(SEND, `/channels/${ch}/messages`, 0, body(content, extra)); return a === "" ? { content } : JSON.parse(a); };
const reset = () => { calls.length = 0; logs.length = 0; toasts.length = 0; };

// ---- cancelled at Enter: kept in the box, nothing sent ------------------------------------------
reset();
check("a listener cancels at Enter: CANCEL (the core keeps the box: text, attachments, reply bar)", C.preSend("please veto this", "1"), "CANCEL");
check("... the protecting one ran first, the ones after the canceller weren't asked", calls, ["Guard", "Replace", "Veto"]);
check("... nothing is left over for a request", rest("please veto this").content, "please veto this");
// (no Enter run matched: that request ran all of them, as one that never passed Enter would)

// ---- not cancelled: one run, the request gets what Enter changed ----------------------------------
reset();
check("nothing cancels: sent", C.preSend("teh secret shh reply", "1"), "");
const enterCalls = calls.slice();
calls.length = 0;
const sent = rest("teh secret shh reply", { message_reference: { message_id: "9", channel_id: "1" } });
check("... the text as the listeners at Enter made it", sent.content, "the ***** shh reply");
check("... their other changes too (flags)", sent.flags, 1 << 12);
check("... the listener that needs the reply target ran on the request, with it", sent.allowed_mentions?.replied_user, false);
// Reply asked for the reply target at Enter: its call there is undone, it and the ones after it
// run on the request (the only listener asked twice, its changes counted once)
check("... at Enter up to the one that needs the reply target", enterCalls, ["Guard", "Replace", "Veto", "Silent", "Reply"]);
check("... it and the ones after it on the request, the others not again", calls, ["Reply", "Later"]);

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

// ---- the core cut preSend off (over its time): kept in the box only with a protecting listener --
reset();
check("cut off, a protecting listener is on: kept in the box, with a note", [C.preSendStuck(), toasts.length], ["true", 1]);

// ---- __cinder.preSend never throws -------------------------------------------------------------
check("preSend with no text: sent", C.preSend(undefined, "1"), "");

done();
