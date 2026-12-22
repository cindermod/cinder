// Node test: cancelling a message on the desktop core at Enter (@api/MessageEvents preSend, ui/composer.cpp).
// The core can't stop a REST request, but its Enter hook can keep a message from being sent with the
// message box as it was. The pre-send listeners run once: at Enter as far as they can, the rest on
// the request, with what the ones at Enter changed already in the body.
// Run: node runtime/test/desktopcancel_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages";
const logs = [], toasts = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, log: (l, t) => logs.push([l, String(t)]),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, toast: m => { toasts.push(String(m)); return true; },
}, { allowErrors: /Listener encountered|boom/ });
check("windows core with its Enter hook: message.cancel", [C.host.has("message.cancel"), C.host.full()], [true, false]);

const calls = [];
globalThis.dc = { calls };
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
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        onBeforeMessageSend(_, m) { D.calls.push("Guard"); if (m.content.includes("break")) throw new Error("boom"); m.content = m.content.replace("secret", "*****"); } });
    export const GuardLate = definePlugin({ name: "GuardLate", description: "d", authors: [], protects: "keys",
        onBeforeMessageSend(_, m) {
            if (!m.content.includes("key")) return;
            // (thenables that settle when asked: Node can't run its promise jobs inside a synchronous
            // call, the core's runJobs does; the wait itself is MessageEvents' settle)
            if (m.content.includes("keyhang")) return { then() { } };   // never answers
            if (m.content.includes("keyfail")) return { then(_, no) { no(new Error("boom")); } };
            return { then(ok) { m.content = m.content.replace("key", "***"); ok(); } };
        } });
` }, { imports: BOOT_IMPORTS });
C.sync();
const body = (content, extra) => JSON.stringify({ content, tts: false, nonce: "1", ...extra });
const rest = (content, extra) => { const a = C.http(SEND, "/channels/1/messages", 0, body(content, extra)); return a === "" ? { content } : JSON.parse(a); };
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
check("an async ordinary listener at Enter: sent, nothing prepared", C.preSend("async teh", "1"), "");
calls.length = 0;
// (the Enter run is dropped: the request runs all of them, Later waited for there)
check("... on the request every listener runs", [rest("async teh").content, calls.length], ["async the", 6]);

// ---- a protecting listener that answers later is waited for at Enter -----------------------------
reset();
check("a protecting async listener finishes at Enter: sent", C.preSend("my key", "1"), "");
calls.length = 0;
check("... with its change, nobody asked twice", [rest("my key").content, calls], ["my ***", []]);
reset();
check("a protecting async listener fails at Enter: CANCEL, kept in the box", C.preSend("keyfail", "1"), "CANCEL");
check("... with a toast", /GuardLate.*keys/.test(toasts[0] ?? ""), true);

reset();
check("a protecting async listener not done in 5 s at Enter: CANCEL, kept in the box", C.preSend("keyhang", "1"), "CANCEL");
check("... with a toast", /GuardLate.*keys/.test(toasts[0] ?? ""), true);

// ---- the core cut preSend off (over its time): kept in the box only with a protecting listener --
reset();
check("cut off, a protecting listener is on: kept in the box, with a note", [C.preSendStuck(), toasts.length], ["true", 1]);

// ---- __cinder.preSend never throws -------------------------------------------------------------
check("preSend with no text: sent", C.preSend(undefined, "1"), "");

done();
