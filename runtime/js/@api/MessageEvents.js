/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's MessageEvents API on Phoenix: pre-send / pre-edit listeners run on the REST request
// that sends (POST /channels/:id/messages) or edits (PATCH /channels/:id/messages/:id) a message.
// Listeners may change messageObj.content / tts and options.allowedMentions. Async listeners are
// awaited, network included (fetch: Translate's auto-translate), for up to 5 seconds. Where the host
// can wait inside the request (the desktop core), the request waits for them (__native.waitIO);
// elsewhere (a phone) the answer comes later (js/cinder.js httpBody): the listeners after an async
// one run when it is done, and one whose plugin was switched off meanwhile is left out, its changes
// undone. A listener that returns { cancel: true } stops the message: the listeners after it aren't
// asked (docs/host-contract.md "Cancelling"), and where the host can stop a request
// (__cinder.host.full()) it isn't sent. The desktop core can't stop one yet: there the message goes
// out exactly as the user typed it, without any listener's changes, and that is logged (never half
// changed).
// A listener that fails or runs out of time only loses its own changes: what the listeners before it
// changed stays (on a phone, the body after each finished listener is handed to js/cinder.js
// through info.progress, which is what a timeout sends). Listeners of plugins that protect
// something (definePlugin({ protects })) run first; when one of them fails or runs out of time, the
// message isn't sent where the host can stop it (C.protectFailed), and goes out as before elsewhere.
// Cinder extra: options.flags (message flags, e.g. 1 << 12 = silent) can be changed too.
import { addHttpInterceptor } from "@api/Http";
import { ChannelStore } from "cinder/stores";

const N = globalThis.__native;
const C = globalThis.__cinder;
const sendListeners = new Set();
const editListeners = new Set();

// { value, ok }: ok false when it failed or did not finish within 5 s (its changes are undone).
function settle(v) {
    if (!v || typeof v.then !== "function") return { value: v, ok: true };
    let out, done = false, ok = false;
    v.then(r => { out = r; done = ok = true; }, e => { done = true; console.error("[MessageEvents] listener failed", e); });
    N.runJobs();
    const until = Date.now() + 5000;
    while (!done && Date.now() < until) N.waitIO(50);
    if (!done) console.warn("[MessageEvents] async listener did not finish within 5 s; sent without its changes");
    return { value: out, ok };
}

const toCamelRef = r => r && { channelId: r.channel_id, messageId: r.message_id, guildId: r.guild_id, type: r.type, failIfNotExists: r.fail_if_not_exists };

// Runs the listeners in order. True when one cancelled the message: that is final, the ones after it
// aren't asked (what the host does with it: js/cinder.js httpStep). Where the host can't wait inside
// the request, an async listener makes this a promise of that, and the listeners after it run when
// it is done; once the host has its answer (over(): the time is up), no other listener starts.
// save() keeps what listeners may change and returns a function that puts it back; done() hands the
// body after each finished listener to the host side (info.progress), running(o) the plugin at work.
// pick(l): the listeners this run is for (the guard's or the ordinary ones, below).
function run(listeners, args, what, save, over, done, running, key, pick) {
    const owner = l => C.ownerOf(l);
    const list = [...listeners].filter(pick);
    const waits = C.host.has("wait");
    const cancelled = r => !!r?.cancel;
    // A listener failed or ran out of time: its changes undone; true when the message must stop
    // (a protecting plugin's, where the host can stop it). One switched off while it worked is left
    // out however it ended (finished or failed, as js/cinder.js switchedOff): never a failure.
    const lost = (l, undo, why) => {
        undo();
        if (!listeners.has(l)) return false;
        const o = owner(l);
        return !!(C.protects(o) && C.protectFailed(o, key, why));
    };
    const from = i => {
        for (; i < list.length; i++) {
            if (over()) return false;   // answered already: nothing done now has an effect
            const l = list[i];
            if (!listeners.has(l)) continue;   // its plugin stopped meanwhile
            const undo = save();
            try {
                running(owner(l));
                let r = C.callOwned(l, undefined, ...args);   // under the owner that added it
                if (waits) {
                    const got = settle(r);
                    if (!listeners.has(l)) { undo(); continue; }   // switched off while it worked: left out
                    if (!got.ok) { if (lost(l, undo, "failed or took too long")) return true; done(); continue; }
                    r = got.value;
                } else if (r && typeof r.then === "function") {
                    const next = i + 1;
                    const after = v => {
                        if (over()) return false;
                        if (!listeners.has(l)) { undo(); return from(next); }   // switched off while it worked: left out
                        if (cancelled(v)) return true;
                        done();
                        return from(next);
                    };
                    return Promise.resolve(r).then(after, e => {
                        console.error("[MessageEvents] listener failed", e);
                        if (over()) return false;
                        if (!listeners.has(l)) { undo(); return from(next); }   // switched off while it worked: left out
                        if (lost(l, undo, "failed")) return true;
                        done();
                        return from(next);
                    });
                }
                if (cancelled(r)) return true;
                done();
            } catch (e) {
                console.error(`[MessageEvents] ${what}: Listener encountered an unknown error\n`, e);
                if (lost(l, undo, "failed")) return true;
                done();
            }
        }
        return false;
    };
    return from(0);
}
const thenDo = (r, f) => r && typeof r.then === "function" ? r.then(f) : f(r);

// Each route has two interceptors: the guard runs the listeners of plugins that protect something,
// the other the rest. js/cinder.js runs every protecting handler (plugins' own and the guard) before
// every ordinary one (cinderProtects), so a slow ordinary handler can never keep a protecting
// listener from its turn, and one that is still to come when the time runs out counts as failed.
const guarding = l => !!C.protects(C.ownerOf(l));
const ordinary = l => !guarding(l);
const onSend = base => (body, info) => {
    const { path, isAnswered, progress, running } = info;
    const ran = info.ranAtEnter;   // listeners that ran at Enter (preSend below): never twice
    const pick = ran ? l => base(l) && !ran.has(l) : base;
    if (![...sendListeners].some(pick) || typeof body !== "object" || !body) return;
    const channelId = path.split("/")[2];
    const messageObj = { content: body.content ?? "", tts: !!body.tts, validNonShortcutEmojis: [], invalidEmojis: [] };
    const options = {
        messageReference: toCamelRef(body.message_reference),
        // Discord's default when a client sends none: everything pings, replies ping the author.
        // Copies, never the body's own arrays: a listener's change must be undoable (save() below), and
        // the body stays what Phoenix sent (sendBody compares against it).
        allowedMentions: body.allowed_mentions
            ? { parse: [...body.allowed_mentions.parse ?? []], repliedUser: body.allowed_mentions.replied_user ?? true }
            : { parse: ["users", "roles", "everyone"], repliedUser: true },
        stickerIds: Array.isArray(body.sticker_ids) ? [...body.sticker_ids] : body.sticker_ids,
        location: "chat_input",
        flags: body.flags ?? 0,
    };
    const props = {
        content: messageObj.content, channel: ChannelStore.getChannel(channelId),
        hasStickers: !!body.sticker_ids?.length, hasAttachments: !!body.attachments?.length,
        openWarningPopout() { },
    };
    const save = () => {
        const { content, tts } = messageObj, { flags, allowedMentions } = options;
        const mentions = allowedMentions && { ...allowedMentions, parse: [...allowedMentions.parse ?? []] };
        return () => {   // (a copy each time: what is put back is never an object a listener holds)
            Object.assign(messageObj, { content, tts });
            Object.assign(options, { flags, allowedMentions: mentions && { ...mentions, parse: [...mentions.parse] } });
        };
    };
    const done = () => progress?.(sendBody(body, messageObj, options));
    return thenDo(run(sendListeners, [channelId, messageObj, options, props], "MessageSendHandler", save, isAnswered ?? (() => false),
        done, o => running?.(o), "req:POST /channels/:id/messages", pick),
    cancelled => cancelled ? C.CANCEL : sendBody(body, messageObj, options));
};

function sendBody(body, messageObj, options) {
    const out = { ...body, content: messageObj.content, tts: messageObj.tts };
    if (options.flags) out.flags = options.flags; else delete out.flags;
    const am = options.allowedMentions;
    const before = body.allowed_mentions ?? { parse: ["users", "roles", "everyone"], replied_user: true };
    if (am && (am.repliedUser !== (before.replied_user ?? true) || JSON.stringify(am.parse) !== JSON.stringify(before.parse ?? []))) {
        out.allowed_mentions = { ...before, parse: [...am.parse ?? []], replied_user: am.repliedUser };
    }
    return out;
}

const onEdit = pick => (body, { path, isAnswered, progress, running }) => {
    if (![...editListeners].some(pick) || typeof body !== "object" || !body || typeof body.content !== "string") return;
    const [, , channelId, , messageId] = path.split("/");
    const messageObj = { content: body.content, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
    const save = () => { const content = messageObj.content; return () => { messageObj.content = content; }; };
    const done = () => progress?.({ ...body, content: messageObj.content });
    return thenDo(run(editListeners, [channelId, messageId, messageObj], "MessageEditHandler", save, isAnswered ?? (() => false),
        done, o => running?.(o), "req:PATCH /channels/:id/messages/:id", pick),
    cancelled => cancelled ? C.CANCEL : { ...body, content: messageObj.content });
};

// ---- at Enter (the desktop core: ui/composer.cpp, feature "message.cancel") ---------------------
// The desktop core can't stop a REST request, but it can stop the send itself, before Phoenix clears
// the message box and shows the pending message: at Enter, __cinder.preSend(text, channelId) runs
// the pre-send listeners on what was typed, and "CANCEL" keeps everything as it is (Phoenix's own
// "nothing" that doesn't clear the box: the text, attachments and reply bar stay).
// One run: the listeners run at Enter in their order (protecting ones first) until one needs what
// only the request knows (the reply target options.messageReference, the stickers
// options.stickerIds, props.hasAttachments / hasStickers) or is an ordinary one that answers later
// (a promise: Translate): that one and the rest run on the request, as everywhere else, with what
// the ones at Enter changed already in the body (enterSend, the first handler of all).
// This runs on Phoenix's UI thread, so it never waits long: a protecting listener that answers
// later gets ENTER_WAIT_MS. Not there by then, the message stays in the box and the run goes on in
// the background (one per channel); when it is through, a toast asks to press Enter again, and that
// Enter (the same text in the same channel) sends it with what the run did. It doesn't send by
// itself: the hook sees only the text, not the attachments or the reply target, and it can send
// only from inside Phoenix's own Enter. Failed, or not through PROTECT_MS after Enter: the toast
// that it wasn't sent, and the text stays.
const PREPARED_MS = 15000, ENTER_WAIT_MS = 50, PROTECT_MS = 5000;
const prepared = [];   // { channelId, typed, content, tts, flags, mentions, ran, at }: for enterSend
const waiting = new Map();   // channelId -> a run still at work in the background, or through ("ready")
const nowMs = () => (typeof N.now === "function" ? N.now() : Date.now());
const DEFAULT_MENTIONS = () => ({ parse: ["users", "roles", "everyone"], repliedUser: true });
const sameMentions = (a, b) => !!a && !!b && a.repliedUser === b.repliedUser && JSON.stringify(a.parse ?? []) === JSON.stringify(b.parse ?? []);
const toast = (m, kind) => { try { N.toast?.(m, kind); } catch { } };

function notSent(o, why) {
    console.warn(`[MessageEvents] ${o} ${why} at Enter; not sent, as ${o} protects ${C.protects(o)}`);
    toast(`Not sent: ${o} (protects ${C.protects(o)}) ${why}. Try again.`, "failure");
    return "CANCEL";
}

// A promise's answer if it comes within ms (the core's runJobs / waitIO run its jobs meanwhile).
function settleFor(v, ms) {
    const got = { done: false, ok: false, value: undefined };
    v.then(r => { got.value = r; got.done = got.ok = true; }, () => { got.done = true; });
    N.runJobs();
    const until = Date.now() + ms;
    while (!got.done && Date.now() < until) N.waitIO(10);
    return got;
}

function newRun(text, channelId) {
    const run = { channelId, typed: text, ran: new Set(), wanted: false, state: "", entry: null, deadline: nowMs() + PROTECT_MS };
    const want = v => { run.wanted = true; return v; };
    run.messageObj = { content: text, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
    run.options = {
        get messageReference() { return want(undefined); }, get stickerIds() { return want(undefined); },
        allowedMentions: DEFAULT_MENTIONS(), location: "chat_input", flags: 0,
    };
    run.props = {
        content: text, channel: ChannelStore.getChannel(channelId),
        get hasStickers() { return want(false); }, get hasAttachments() { return want(false); },
        openWarningPopout() { },
    };
    run.list = [...[...sendListeners].filter(guarding), ...[...sendListeners].filter(ordinary)];
    return run;
}

function snapshot(run) {
    const { messageObj, options } = run, { content, tts } = messageObj, { flags, allowedMentions } = options;
    const mentions = allowedMentions && { ...allowedMentions, parse: [...allowedMentions.parse ?? []] };
    return () => {
        Object.assign(messageObj, { content, tts });
        Object.assign(options, { flags, allowedMentions: mentions && { ...mentions, parse: [...mentions.parse] } });
    };
}

// The run's listeners from i on: "DONE" (run.entry: what the ones that ran changed, or null),
// "CANCEL", or "WAIT" (a protecting one answers later: the run goes on in the background).
function step(run, i, atEnter) {
    const { list, channelId, messageObj, options, props } = run;
    for (; i < list.length; i++) {
        const l = list[i];
        if (!sendListeners.has(l)) continue;
        const undo = snapshot(run), o = C.ownerOf(l), guard = !!C.protects(o);
        run.wanted = false;
        let r;
        try {
            r = C.callOwned(l, undefined, channelId, messageObj, options, props);
        } catch (e) {
            undo();
            if (run.wanted) break;   // (it failed on what it couldn't know yet): on the request
            console.error("[MessageEvents] MessageSendHandler: Listener encountered an unknown error\n", e);
            if (guard) return notSent(o, "failed");
            run.ran.add(l);   // its changes undone, done with
            continue;
        }
        if (run.wanted) { undo(); break; }   // on the request, with the reply and the attachments
        if (r && typeof r.then === "function") {
            if (!guard) { undo(); break; }   // ordinary, answers later: it and the rest on the request
            const got = atEnter ? settleFor(r, ENTER_WAIT_MS) : { done: false };
            if (!got.done) { later(run, i, r, undo, o); return "WAIT"; }
            if (!sendListeners.has(l)) { undo(); continue; }   // switched off while it worked: left out
            if (!got.ok) { undo(); return notSent(o, "failed"); }
            r = got.value;
        }
        if (r?.cancel) return "CANCEL";
        run.ran.add(l);
    }
    run.entry = run.ran.size ? {
        channelId, typed: run.typed, content: messageObj.content, tts: messageObj.tts, flags: options.flags,
        mentions: sameMentions(options.allowedMentions, DEFAULT_MENTIONS()) ? null : options.allowedMentions,
        ran: run.ran, at: nowMs(),
    } : null;
    return "DONE";
}

const drop = run => { if (waiting.get(run.channelId) === run) waiting.delete(run.channelId); };

// list[i], a protecting listener, answers later: the run waits for it in the background, at most
// until run.deadline, then goes on from i + 1.
function later(run, i, r, undo, o) {
    run.state = "pending";
    waiting.set(run.channelId, run);
    let over = false;
    const l = run.list[i];
    // The rest of the run, from i + 1, in the background.
    const goOn = () => {
        const out = step(run, i + 1, false);
        if (out === "WAIT") return;
        if (out === "CANCEL") { drop(run); return; }
        run.state = "ready";
        run.at = nowMs();
        toast("Checked: press Enter to send", "success");
    };
    const timer = setTimeout(() => {
        if (over) return;
        over = true;
        if (waiting.get(run.channelId) !== run) return;
        undo();
        if (!sendListeners.has(l)) return goOn();   // switched off: left out, not a failure
        drop(run); notSent(o, "took too long");
    }, Math.max(0, run.deadline - nowMs()));
    const end = () => { over = true; clearTimeout(timer); return waiting.get(run.channelId) === run; };
    // Switched off while it worked: left out however it ends (finished, cancelled or failed), as on
    // the request (js/cinder.js switchedOff); what ran before it stays.
    r.then(v => {
        if (over || !end()) return;
        if (!sendListeners.has(l)) { undo(); return goOn(); }
        if (v?.cancel) { drop(run); return; }
        run.ran.add(l);
        goOn();
    }, e => {
        if (over || !end()) return;
        console.error("[MessageEvents] MessageSendHandler: listener failed\n", e);
        undo();
        if (!sendListeners.has(l)) return goOn();
        drop(run); notSent(o, "failed");
    });
}

function preSend(text, channelId) {
    for (let i = prepared.length - 1; i >= 0; i--) if (nowMs() - prepared[i].at > PREPARED_MS) prepared.splice(i, 1);
    if (!sendListeners.size || typeof text !== "string") return "";
    const w = waiting.get(channelId);
    if (w) {
        if (w.typed.trim() === text.trim()) {
            if (w.state === "pending") return "CANCEL";   // still at work: one waiting send per channel
            waiting.delete(channelId);
            if (nowMs() - w.at <= PREPARED_MS) {   // through: this Enter sends it
                if (w.entry) prepared.push(w.entry);
                return "";
            }
        } else waiting.delete(channelId);   // other text: what was checked doesn't count (a late answer is dropped)
    }
    const run = newRun(text, channelId);
    const out = step(run, 0, true);
    if (out === "WAIT" || out === "CANCEL") return "CANCEL";
    if (run.entry) prepared.push(run.entry);
    return "";
}
C.preSendAtEnter = preSend;
// preSend was cut off by the core (a listener ran over its time): what it began is dropped; with a
// protecting listener the message stays in the box (it may not have had its turn), else it goes
// and all listeners run on the request.
C.preSendAtEnterStuck = () => {
    const g = [...sendListeners].find(guarding);
    if (!g) return false;
    notSent(C.ownerOf(g), "took too long");
    return true;
};

// The request of a message preSend began: what its listeners at Enter changed goes into the body
// first (this handler runs before all others: cinderFirst), and they are not asked again.
function enterSend(body, info) {
    if (!prepared.length || typeof body?.content !== "string") return;
    const channelId = info.path.split("/")[2], t = body.content.trim();
    const i = prepared.findIndex(e => e.channelId === channelId && e.typed.trim() === t && nowMs() - e.at <= PREPARED_MS);
    if (i === -1) return;
    const e = prepared.splice(i, 1)[0];
    info.ranAtEnter = e.ran;
    const out = { ...body, content: e.content, tts: e.tts };
    if (e.flags) out.flags = e.flags; else delete out.flags;
    if (e.mentions) {
        const before = body.allowed_mentions ?? { parse: ["users", "roles", "everyone"], replied_user: true };
        out.allowed_mentions = { ...before, parse: [...e.mentions.parse ?? []], replied_user: e.mentions.repliedUser };
    }
    return out;
}
enterSend.cinderFirst = true;

const guardSend = onSend(guarding), guardEdit = onEdit(guarding);
guardSend.cinderProtects = () => [...sendListeners].some(guarding);
guardEdit.cinderProtects = () => [...editListeners].some(guarding);
addHttpInterceptor("request", "POST /channels/:id/messages", enterSend);
addHttpInterceptor("request", "POST /channels/:id/messages", guardSend);
addHttpInterceptor("request", "POST /channels/:id/messages", onSend(ordinary));
addHttpInterceptor("request", "PATCH /channels/:id/messages/:id", guardEdit);
addHttpInterceptor("request", "PATCH /channels/:id/messages/:id", onEdit(ordinary));

export function addMessagePreSendListener(listener) { sendListeners.add(C.claim(listener)); return listener; }
export function addMessagePreEditListener(listener) { editListeners.add(C.claim(listener)); return listener; }
export function removeMessagePreSendListener(listener) { return sendListeners.delete(listener); }
export function removeMessagePreEditListener(listener) { return editListeners.delete(listener); }

// Message clicks: called with (message, channel, event) after the plugins' onMessageClick, for the
// clicks those get (core: __cinder.messageClick).
const clickListeners = C.messageClickListeners;
export function addMessageClickListener(listener) { clickListeners.add(C.claim(listener)); return listener; }
export function removeMessageClickListener(listener) { return clickListeners.delete(listener); }

// definePlugin({ onBeforeMessageSend, onBeforeMessageEdit }), registered while the plugin runs
// (onMessageClick is called by the core itself).
globalThis.__cinder.pluginHooks.add({
    start(p) {
        if (p.onBeforeMessageSend) addMessagePreSendListener(p.__preSend = p.onBeforeMessageSend.bind(p));
        if (p.onBeforeMessageEdit) addMessagePreEditListener(p.__preEdit = p.onBeforeMessageEdit.bind(p));
    },
    stop(p) {
        if (p.__preSend) removeMessagePreSendListener(p.__preSend);
        if (p.__preEdit) removeMessagePreEditListener(p.__preEdit);
    },
});
