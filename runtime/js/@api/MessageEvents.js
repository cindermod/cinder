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
// asked, and it isn't sent. Where the host can stop a request
// (__cinder.host.full()) it stops it; the desktop core can't, so there js/cinder.js refuses it: the
// body becomes "{}", which Discord turns down, so Phoenix shows the message as failed and nothing of
// it leaves (C.protectFailed, httpStep). At Enter the desktop core keeps it in the box (preSend).
// A listener that fails or runs out of time only loses its own changes: what the listeners before it
// changed stays (on a phone, the body after each finished listener is handed to js/cinder.js
// through info.progress, which is what a timeout sends). Listeners of plugins that protect
// something (definePlugin({ protects })) run first; when one of them fails or runs out of time, the
// message isn't sent (C.protectFailed: stopped, or refused as above).
// Cinder extra: options.flags (message flags, e.g. 1 << 12 = silent) can be changed too; options.nonce
// (read only) is the request's own, the same when a message is tried again, and missing at Enter.
// "@silent " in front of a message: Discord takes it off and sends the silent flag instead. Listeners
// never see it, at Enter or on the request: the text is without it and options.flags has 1 << 12.
// One that a listener puts in front goes the same way (unsilence).
import { addHttpInterceptor } from "@api/Http";
import { ChannelStore } from "cinder/stores";

const N = globalThis.__native;
const C = globalThis.__cinder;
const sendListeners = new Set();
const editListeners = new Set();

// { value, ok, done }: ok false when it failed or did not finish within 5 s (done false; its changes
// are undone).
// o: the listener's plugin; its timers run during the wait (C.waitHere), no other plugin's.
function settle(v, o) {
    if (!v || typeof v.then !== "function") return { value: v, ok: true, done: true };
    const got = C.waitHere(v, 5000, [o]);
    const e = got.error;   // (e: the log has where it was, never its text)
    if (got.done && !got.ok) { console.error("[MessageEvents] listener failed", e); leftOut(o, e); }
    if (!got.done) console.warn("[MessageEvents] async listener did not finish within 5 s; sent without its changes");
    return { value: got.value, ok: got.ok, done: got.done };
}

const SILENT = 1 << 12, SILENT_RE = /^@silent\s+/;
// A leading "@silent " in m's text becomes the silent flag in o (plugins never see it).
function unsilence(m, o) {
    if (typeof m?.content !== "string" || !SILENT_RE.test(m.content)) return;
    m.content = m.content.replace(SILENT_RE, "");
    o.flags = (o.flags ?? 0) | SILENT;
}

const toCamelRef = r => r && { channelId: r.channel_id, messageId: r.message_id, guildId: r.guild_id, type: r.type, failIfNotExists: r.fail_if_not_exists };

// A deep copy of what a listener may change (plain data: text, flags, mention and sticker lists,
// the reply target).
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

// What a listener left can be something that no request can have: a part of Vencord's that Cinder doesn't have (cinder/standin),
// a BigInt. This throws then, before any of it counts, and the listener is left out like one that failed.
const sendable = (m, o) => { JSON.stringify([m, o?.allowedMentions, o?.flags]); };

const isSendable = (c, by) => { try { sendable(c.m, c.o); return true; } catch (e) { console.error("[MessageEvents] listener failed", e); leftOut(by, e); return false; } };

// The message goes out without what this plugin does to it, because it asked for a part that isn't there. Whoever counts on the
// plugin has to see that. (a protecting one's message doesn't go out, and another toast says so)
const leftOut = (by, e) => { if (!C.protects(by)) C.saySentWithout(by, e); };

// Runs the listeners in order. True when one cancelled the message: that is final, the ones after it
// aren't asked (what the host does with it: js/cinder.js httpStep). Where the host can't wait inside
// the request, an async listener makes this a promise of that, and the listeners after it run when
// it is done; once the host has its answer (over(): the time is up), no other listener starts.
// Each listener works on copies of its own (fresh(): { args, ... }); keep(c) makes them the
// message once it finished, so what a listener that failed, ran out of time or was switched off
// changed (or changes later, holding on to its copies) never reaches the message or the next
// listener. done() hands the body after each finished listener to the host side (info.progress),
// running(o) the plugin at work, left(fn) a function that names the protecting plugin still to
// finish (js/cinder.js unguarded, at the time limit). pick(l): the listeners this run is for (the
// guard's or the ordinary ones, below).
// A listener counts only under the start of its plugin it was called in (C.startOf): switched off
// while it worked, it is left out however it ends; switched on again meanwhile, it runs once more.
// reuse(l, st): the answer this listener gave at Enter for this message ({ r, c, fits }), used once
// instead of calling it again; fits() false (it read what the message turned out to have) asks it
// again.
function run(listeners, what, fresh, keep, over, done, running, key, pick, left, finished, reuse, cancelledBy) {
    const owner = l => C.ownerOf(l);
    const list = [...listeners].filter(pick);
    const waits = C.host.has("wait");
    const cancelled = r => !!r?.cancel;
    const live = (l, st) => listeners.has(l) && C.startOf(owner(l)) === st;
    // list[i] as it is now: the same listener, the one its plugin added anew when it was switched off
    // and on again (a bound function of its own), or null while it is off.
    const current = i => {
        const l = list[i];
        if (listeners.has(l)) return l;
        const o = owner(l);
        if (!o || !C.startOf(o)) return null;
        const x = [...listeners].find(n => owner(n) === o && pick(n) && !list.includes(n));
        if (x) list[i] = x;
        return x ?? null;
    };
    let at = 0;   // the listener at work, or the next one
    left?.(() => {
        for (let j = at; j < list.length; j++) {
            const l = current(j);
            if (l && C.protects(owner(l))) return owner(l);
        }
        return null;
    });
    // A listener failed or ran out of time: true when the message must stop (a protecting plugin's,
    // where the host can stop it). One switched off meanwhile is never a failure.
    const lost = (l, st, why) => {
        if (!live(l, st)) return false;
        const o = owner(l);
        if (!C.protects(o)) return false;
        if (C.protectFailed(o, key, why)) return true;
        finished?.(o);   // a host that can't stop it: logged, its turn is over
        return false;
    };
    const rerun = new Set();   // indexes run once more already (once each)
    const fromEnter = (l, st) => reuse ? reuse(l, st) : null;
    const once = i => { if (rerun.has(i) || !current(i)) return false; rerun.add(i); return true; };
    const from = i => {
        for (; i < list.length; i++) {
            at = i;
            if (over()) return false;   // answered already: nothing done now has an effect
            const l = current(i);
            if (!l) continue;   // its plugin stopped meanwhile
            const st = C.startOf(owner(l));
            const pre = fromEnter(l, st);   // asked at Enter already: that answer, not a second call
            const c = pre ? pre.c : fresh();
            try {
                running(owner(l));
                let r = pre ? pre.r : C.callOwned(l, undefined, ...c.args);   // under the owner that added it
                if (waits) {
                    const got = settle(r, owner(l));
                    if (!live(l, st)) { if (once(i)) i--; continue; }   // switched off meanwhile (on again: once more)
                    if (pre && !pre.fits()) { i--; continue; }   // it read a reply or files it couldn't see at Enter: asked again
                    if (!got.ok) { if (lost(l, st, got.done ? "failed" : "took too long")) return true; continue; }
                    r = got.value;
                } else if (r && typeof r.then === "function") {
                    const after = v => {
                        if (over()) return false;
                        if (!live(l, st)) return from(once(i) ? i : i + 1);   // switched off meanwhile: left out (on again: once more)
                        if (pre && !pre.fits()) return from(i);
                        if (cancelled(v)) { cancelledBy?.(owner(l)); return true; }
                        if (!isSendable(c, owner(l))) return lost(l, st, "failed") || from(i + 1);
                        keep(c); finished?.(owner(l)); done();
                        return from(i + 1);
                    };
                    return Promise.resolve(r).then(after, e => {
                        console.error("[MessageEvents] listener failed", e);
                        if (over()) return false;
                        leftOut(owner(l), e);
                        if (!live(l, st)) return from(once(i) ? i : i + 1);
                        if (lost(l, st, "failed")) return true;
                        return from(i + 1);
                    });
                }
                if (cancelled(r)) { cancelledBy?.(owner(l)); return true; }
                keep(c); finished?.(owner(l)); done();
            } catch (e) {
                console.error(`[MessageEvents] ${what}: Listener encountered an unknown error\n`, e);
                leftOut(owner(l), e);
                if (lost(l, st, "failed")) return true;
            }
        }
        at = list.length;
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
const SEND_KEY = "req:POST /channels/:id/messages";
// key: the route it runs on, for what is said when it must not go (a forum post: THREAD_KEY, below).
const onSend = (base, key = SEND_KEY) => (body, info) => {
    const { path, isAnswered, progress, running, guardsLeft, finished, cancelledBy } = info;
    // the listeners that ran at Enter (preSend below), in the start they ran in: never twice
    const ran = ranAtEnter.get(info);
    const pick = ran ? l => base(l) && !ran.has(l) : base;
    if (![...sendListeners].some(pick) || typeof body !== "object" || !body) return;
    const channelId = path.split("/")[2];
    // The message as the listeners that finished left it; each listener gets copies of it (run).
    // Copies of the body too, never its own arrays: it stays what Phoenix sent (sendBody compares).
    const state = {
        m: { content: body.content ?? "", tts: !!body.tts, validNonShortcutEmojis: [], invalidEmojis: [] },
        o: {
            messageReference: toCamelRef(body.message_reference),
            // Discord's default when a client sends none: everything pings, replies ping the author.
            allowedMentions: body.allowed_mentions
                ? { parse: [...body.allowed_mentions.parse ?? []], repliedUser: body.allowed_mentions.replied_user ?? true }
                : { parse: ["users", "roles", "everyone"], repliedUser: true },
            stickerIds: clone(body.sticker_ids),
            location: "chat_input",
            flags: body.flags ?? 0,
            nonce: body.nonce,
        },
    };
    const channel = ChannelStore.getChannel(channelId);
    const fresh = () => {
        const m = clone(state.m), o = clone(state.o);
        const props = {
            content: m.content, channel,
            hasStickers: !!body.sticker_ids?.length, hasAttachments: !!body.attachments?.length,
            openWarningPopout() { },
        };
        return { m, o, args: [channelId, m, o, props] };
    };
    const keep = c => { sendable(c.m, c.o); unsilence(c.m, c.o); state.m = c.m; state.o = c.o; };
    const done = () => progress?.(sendBody(body, state.m, state.o));
    // The answers given at Enter by listeners that run here all the same (after one that is asked
    // again, as it read what the message turned out to have, or a promise still to come): each its
    // copies, as this run's own, once.
    const answers = carriedAtEnter.get(info);
    const reuse = answers && ((l, st) => {
        const k = answers.get(l);
        // (only for the message it was asked about: one asked again here, or a protecting plugin that
        // ran only on the request, changed it since, so it is asked again, on what that left)
        if (!k || k.st !== st || k.again || !pick(l) || !fits(k.c.rd, body) || !sameMessage(k.base, state)) return null;
        answers.delete(l);
        if (k.pending) k.c.rd.real = body;   // what it reads from now on is this request's own
        // Its changes: text and mentions as it left them; tts and flags only where it changed them
        // (Enter knew neither, the request has both: "@silent", a TTS message).
        const c = {
            get m() { const m = clone(k.c.m); if (!!m.tts === k.base.tts) m.tts = state.m.tts; return m; },
            get o() {
                const f = k.c.o.flags ?? 0, b = k.base.flags ?? 0;
                return { ...clone(state.o), allowedMentions: clone(k.c.o.allowedMentions), flags: ((state.o.flags ?? 0) | (f & ~b)) & ~(b & ~f) };
            },
        };
        return { r: k.r, c, fits: () => fits(k.c.rd, body) };
    });
    return thenDo(run(sendListeners, "MessageSendHandler", fresh, keep, isAnswered ?? (() => false),
        done, o => running?.(o), key, pick, guardsLeft, finished, reuse, cancelledBy),
    cancelled => cancelled ? C.CANCEL : sendBody(body, state.m, state.o));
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

const onEdit = pick => (body, { path, isAnswered, progress, running, guardsLeft, finished, cancelledBy }) => {
    if (![...editListeners].some(pick) || typeof body !== "object" || !body || typeof body.content !== "string") return;
    const [, , channelId, , messageId] = path.split("/");
    const state = { m: { content: body.content, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] } };
    const fresh = () => { const m = clone(state.m); return { m, args: [channelId, messageId, m] }; };
    const keep = c => { sendable(c.m); state.m = c.m; };
    const done = () => progress?.({ ...body, content: state.m.content });
    return thenDo(run(editListeners, "MessageEditHandler", fresh, keep, isAnswered ?? (() => false),
        done, o => running?.(o), "req:PATCH /channels/:id/messages/:id", pick, guardsLeft, finished, undefined, cancelledBy),
    cancelled => cancelled ? C.CANCEL : { ...body, content: state.m.content });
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
// Text that starts with "/" may be a command of Discord or a bot, which only Phoenix knows: at Enter
// only the protecting listeners are asked about it. The ordinary ones run on the message request, if
// there is one, so a command never uses up what they do (a one-time switch, a translation).
// A message with files is requested only when they are uploaded, which can take long: what was
// decided at its Enter waits FILES_MS for it.
const PREPARED_MS = 15000, FILES_MS = 60 * 60000, ENTER_WAIT_MS = 50, PROTECT_MS = 5000, CHECKING_MS = 500;
const prepared = [];   // { channelId, typed, plain, silent, state, steps, ran, carry, at }: for enterSend
const waiting = new Map();   // channelId -> a run still at work in the background, or through ("ready")
const nowMs = () => (typeof N.now === "function" ? N.now() : Date.now());
const DEFAULT_MENTIONS = () => ({ parse: ["users", "roles", "everyone"], repliedUser: true });
const sameMentions = (a, b) => !!a && !!b && a.repliedUser === b.repliedUser && JSON.stringify(a.parse ?? []) === JSON.stringify(b.parse ?? []);
const toast = (m, kind) => { try { N.toast?.(m, kind); } catch { } };

function notSent(o, why) {
    console.warn(`[MessageEvents] ${o} ${why} at Enter; not sent, as ${o} protects ${C.protects(o)}`);
    toast(`Not sent: ${C.shownName(o)} (protects ${C.protects(o)}) ${why}. Try again.`, "failure");
    return "CANCEL";
}
// (the note a cancel on the request gets: js/cinder.js httpStep)
function cancelledAtEnter(o) {
    if (o) toast(`Not sent: ${C.shownName(o)} cancelled it. Try again.`, "failure");
    return "CANCEL";
}

// A promise's answer if it comes within ms (the core's runJobs / waitIO run its jobs meanwhile, and
// the timers of o, the listener's plugin: C.waitHere).
const settleFor = (v, ms, o) => C.waitHere(v, ms, [o], 10);

// A run at Enter: the listeners in order, each on copies of its own (fresh), which become the message
// once it finished (keep), as on the request (run above). A listener counts only in the start of
// its plugin it was called in: switched off while it works, it is left out however that ends;
// switched on again meanwhile, it runs once more (once). run.ran: listener -> the start it ran in.
function newRun(text, channelId) {
    const run = { channelId, typed: text, ran: new Map(), steps: [], rerun: new Set(), carry: null, state: "", entry: null, began: nowMs(), deadline: nowMs() + PROTECT_MS };
    // (the listeners get it as the request will have it: "@silent " off, the silent flag on)
    run.m = { content: text, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
    run.o = { allowedMentions: DEFAULT_MENTIONS(), flags: 0 };
    unsilence(run.m, run.o);
    run.plain = run.m.content;
    run.silent = run.plain !== text;
    run.channel = ChannelStore.getChannel(channelId);
    run.list = [...sendListeners].filter(guarding);
    if (!/^\s*\//.test(text)) run.list.push(...[...sendListeners].filter(ordinary));
    return run;
}
// Which plugin a run spends its time in, for the note when the core cuts it off: the one at work
// (run.busy), or one before it that took longer (run.most).
function busyWith(run, o) {
    const b = run.busy, ms = b ? nowMs() - b.at : 0;
    if (b && ms > (run.most?.ms ?? 0)) run.most = { o: b.o, ms };
    run.busy = o ? { o, at: nowMs() } : null;
}
function slowest(run) {
    if (run) busyWith(run, run.busy?.o);
    return run?.most?.o ?? run?.busy?.o ?? null;
}

// Copies for one listener. What only the request knows (the reply target, stickers, attachments)
// reads as none here, and rd notes that it was read: its answer then counts only for a message that
// has none (fits), else it is asked again on the request. Setting the reply target or the stickers
// (rd.set) can't be done here: it is asked again on the request (the rest still have their say here). An answer that is still to come
// when the request takes it (rd.real: that request's body) reads the request's own from then on,
// so a listener that looks after an await sees what is really sent, and is asked once.
function fresh(run) {
    const rd = { reply: false, stickers: false, files: false, set: false, real: null };
    const m = clone(run.m);
    const o = {
        get messageReference() { if (rd.real) return toCamelRef(rd.real.message_reference); rd.reply = true; return undefined; },
        set messageReference(v) { rd.set = true; },
        get stickerIds() { if (rd.real) return clone(rd.real.sticker_ids); rd.stickers = true; return undefined; },
        set stickerIds(v) { rd.set = true; },
        allowedMentions: clone(run.o.allowedMentions), location: "chat_input", flags: run.o.flags,
    };
    const props = {
        content: m.content, channel: run.channel,
        get hasStickers() { if (rd.real) return !!rd.real.sticker_ids?.length; rd.stickers = true; return false; },
        get hasAttachments() { if (rd.real) return !!rd.real.attachments?.length; rd.files = true; return false; },
        openWarningPopout() { },
    };
    return { m, o, rd, base: baseOf(run), args: [run.channelId, m, o, props] };
}
const assumed = rd => rd.reply || rd.stickers || rd.files;
// What a listener at Enter was given (the message before it), to tell on the request whether its
// answer is for the same message.
const baseOf = run => ({ content: run.m.content, tts: !!run.m.tts, flags: run.o.flags ?? 0, mentions: clone(run.o.allowedMentions) });
// (tts and the flags aside: Enter knew neither, and a listener's own changes to them are carried over)
const sameMessage = (b, state) => b.content === state.m.content && sameMentions(b.mentions, state.o.allowedMentions);
const snap = run => ({ m: clone(run.m), o: clone(run.o) });
// An answer that is a promise or has a then() of its own: its then() is called once, here, and what
// it gives is kept for all that wait for it (settleFor, later, the request). A native promise is
// marked handled: a failure is reported where it is waited for, or not at all when nobody does.
function once(r) {
    if (r instanceof Promise) { r.catch(() => { }); return r; }
    const got = { done: false, ok: false, v: undefined, waiting: [] };
    const fin = (ok, v) => {
        if (got.done) return;
        Object.assign(got, { done: true, ok, v });
        for (const [a, b] of got.waiting.splice(0)) try { (ok ? a : b)?.(v); } catch (e) { console.error("[MessageEvents]", e); }
    };
    try { r.then(v => fin(true, v), e => fin(false, e)); } catch (e) { fin(false, e); }
    return { then(a, b) { if (got.done) (got.ok ? a : b)?.(got.v); else got.waiting.push([a, b]); } };
}
// Whether an answer given at Enter holds for the request's body: nothing set that only the request
// has, and none of what it read as "none" is there.
const fits = (rd, body) => !rd.set && !(rd.reply && body.message_reference) &&
    !(rd.stickers && body.sticker_ids?.length) && !(rd.files && body.attachments?.length);
// A listener at Enter finished with v on copies c (the message was before before it); the run goes on
// with the next, so every listener that can be asked at Enter has its say there. Its answer counts
// for a message without what it read as none (fits), else it is asked again on the request (the
// ones before it count, the ones after it are asked again only if that changed the message). One
// that sets the reply target or the stickers (rd.set, again) is always asked again on the request,
// and its changes don't count here.
function ended(run, l, st, c, v, before) {
    const again = !!c.rd.set;
    run.steps.push({ l, st, c, r: v, base: c.base, before, again });
    run.ran.set(l, st);
    if (!again) keepAt(run, c);
}
const keepAt = (run, c) => {
    run.m = { content: c.m.content, tts: !!c.m.tts, validNonShortcutEmojis: [], invalidEmojis: [] };
    run.o = { allowedMentions: clone(c.o.allowedMentions), flags: c.o.flags };
    unsilence(run.m, run.o);
};
const startOf = l => C.startOf(C.ownerOf(l));
const liveAt = (l, st) => sendListeners.has(l) && startOf(l) === st;
// run.list[i] as it is now: itself, the one its plugin added anew after an off and on, or null.
function currentAt(run, i) {
    const l = run.list[i];
    if (sendListeners.has(l)) return l;
    const o = C.ownerOf(l);
    if (!o || !C.startOf(o)) return null;
    const x = [...sendListeners].find(n => C.ownerOf(n) === o && guarding(n) === guarding(l) && !run.list.includes(n));
    if (x) run.list[i] = x;
    return x ?? null;
}
// Switched off and on while it worked: once more (true), else left out.
const onceAt = (run, i) => { if (run.rerun.has(i) || !currentAt(run, i)) return false; run.rerun.add(i); return true; };

// The run's listeners from i on: "DONE" (run.entry: what the ones that ran changed, or null),
// "CANCEL", or "WAIT" (a protecting one answers later: the run goes on in the background).
function step(run, i, atEnter) {
    for (; i < run.list.length; i++) {
        const l = currentAt(run, i);
        if (!l) continue;   // its plugin is off
        const o = C.ownerOf(l);
        busyWith(run, o);
        const guard = !!C.protects(o), st = startOf(l);
        const c = fresh(run), before = snap(run);
        let r;
        try {
            r = C.callOwned(l, undefined, ...c.args);
            sendable(c.m, c.o);
        } catch (e) {
            if (c.rd.set || assumed(c.rd)) {   // (it failed on what it couldn't know yet): asked again on the request
                c.rd.set = true;
                ended(run, l, st, c, undefined, before);
                continue;
            }
            console.error("[MessageEvents] MessageSendHandler: Listener encountered an unknown error\n", e);
            if (guard) return notSent(o, "failed");
            leftOut(o, e);
            run.ran.set(l, st);   // its changes dropped, done with
            continue;
        }
        const later_ = r && typeof r.then === "function";
        if (later_) r = C.runAs(o, once, undefined, r);   // (its then() is its plugin's code)
        if (c.rd.set) {   // it sets the reply or the stickers: asked again on the request (its answer, a promise too, isn't waited for)
            if (!later_ && r?.cancel) return cancelledAtEnter(o);
            ended(run, l, st, c, undefined, before);
            continue;
        }
        if (later_) {
            if (!guard) {   // ordinary, answers later (Translate): the request waits for this answer, it isn't asked again
                run.carry = { l, st, r, c, base: c.base, pending: true };
                break;
            }
            busyWith(run, o);
            const got = atEnter ? settleFor(r, ENTER_WAIT_MS, o) : { done: false };
            run.busy = { o, at: nowMs() };   // (the wait isn't time it was busy)
            if (!got.done) { later(run, i, r, c, o, st, before); return "WAIT"; }
            if (!liveAt(l, st)) { if (onceAt(run, i)) i--; continue; }   // switched off while it worked (on again: once more)
            if (!got.ok || !isSendable(c, o)) return notSent(o, "failed");
            r = got.value;
        }
        if (r?.cancel) return cancelledAtEnter(o);
        ended(run, l, st, c, r, before);
    }
    busyWith(run, null);
    run.entry = run.ran.size || run.carry ? {
        channelId: run.channelId, typed: run.typed, plain: run.plain, silent: run.silent, state: snap(run), steps: run.steps, ran: run.ran, carry: run.carry, at: nowMs(),
    } : null;
    return "DONE";
}

// An entry (or a run that is through) still stands while every listener that ran is on, in the start
// it ran in: one switched off, or off and on, since makes it stale (a fresh run or the request does
// it all again, from what was typed, so nothing counts twice and nothing of an old start counts).
const stands = ran => [...ran].every(([l, st]) => liveAt(l, st));

const drop = run => { if (waiting.get(run.channelId) === run) waiting.delete(run.channelId); };

// list[i], a protecting listener called in start st, answers later on copies c: the run waits for it
// in the background, at most until run.deadline. Switched off meanwhile, it is left out however it
// ends (finished, cancelled, failed or out of time) and the run goes on; switched on again, it runs
// once more.
function later(run, i, r, c, o, st, before) {
    run.state = "pending";
    waiting.set(run.channelId, run);
    let over = false;
    const l = run.list[i];
    // Held for longer than a moment: said once a run.
    run.note ??= setTimeout(() => {
        if (waiting.get(run.channelId) === run && run.state === "pending" && run.pending?.live() && nowMs() < run.deadline) toast("Checking, one moment");
    }, Math.max(0, run.began + CHECKING_MS - nowMs()));
    // The rest of the run, from j, in the background (quiet: for an Enter that sends it at once).
    const goOn = (j, quiet) => {
        run.pending = run.busy = run.most = null;
        const out = step(run, j, false);
        if (out === "WAIT") return;
        if (out === "CANCEL") { drop(run); return; }
        run.state = "ready";
        run.at = nowMs();
        if (!quiet) toast(run.again ? "Checked again: press Enter to send" : "Checked: press Enter to send", "success");
    };
    const left = quiet => goOn(onceAt(run, i) ? i : i + 1, quiet);
    // For an Enter meanwhile (preSend): switched off while it works, it no longer holds the message;
    // the run goes on at once, without it.
    run.pending = {
        live: () => liveAt(l, st),
        skip: () => { if (over) return; over = true; clearTimeout(timer); left(true); },
    };
    const timer = setTimeout(() => {
        if (over) return;
        over = true;
        if (waiting.get(run.channelId) !== run) return;
        if (!liveAt(l, st)) return left();   // switched off: not a failure
        drop(run); notSent(o, "took too long");
    }, Math.max(0, run.deadline - nowMs()));
    const end = () => { over = true; clearTimeout(timer); return waiting.get(run.channelId) === run; };
    r.then(v => {
        if (over || !end()) return;
        if (!liveAt(l, st)) return left();
        if (v?.cancel) { drop(run); cancelledAtEnter(o); return; }
        if (!isSendable(c, o)) { drop(run); notSent(o, "failed"); return; }
        ended(run, l, st, c, v, before);
        goOn(i + 1);
    }, e => {
        if (over || !end()) return;
        console.error("[MessageEvents] MessageSendHandler: listener failed\n", e);
        if (!liveAt(l, st)) return left();
        drop(run); notSent(o, "failed");
    });
}

let entering = null;   // the run the current (or last) Enter works on

// A second account can send the same text in the same channel. Start its
// checks from scratch. Pending callbacks already require their waiting entry.
C.discardPreparedSends = () => {
    prepared.length = 0;
    waiting.clear();
    entering = null;
};

// Enter precedes the upload reservation. Keep its decision attached to the
// reservation even when the same caption is sent again before the upload ends.
function rememberEnter(entry) {
    for (let i = prepared.length - 1; i >= 0; i--) {
        const old = prepared[i];
        if (!old.uploadId && old.channelId === entry.channelId && old.plain.trim() === entry.plain.trim()) prepared.splice(i, 1);
    }
    prepared.push(entry);
}

const reservation = "POST /channels/:id/attachments";
addHttpInterceptor("request", reservation, (body, { path, uploadId }) => {
    if (!uploadId || !Array.isArray(body?.files) || !body.files.length) return;
    const channel = path.split("/")[2];
    for (let i = prepared.length - 1; i >= 0; i--) {
        const e = prepared[i];
        if (e.channelId !== channel) continue;
        if (!e.uploadId && nowMs() - e.at <= PREPARED_MS) e.uploadId = uploadId;
        break;
    }
});
addHttpInterceptor("response", reservation, (body, { path, uploadId }) => {
    if (!uploadId) return;
    const channel = path.split("/")[2];
    const i = prepared.findIndex(e => e.channelId === channel && e.uploadId === uploadId);
    if (i < 0) return;
    const names = Array.isArray(body?.attachments) ? body.attachments.map(a => a?.upload_filename).filter(Boolean) : [];
    // A failed reservation can retry without a fresh Enter.
    if (!names.length) delete prepared[i].uploadId;
    else prepared[i].uploads = new Set(names);
});

function preSend(text, channelId) {
    entering = null;
    for (let i = prepared.length - 1; i >= 0; i--) if (nowMs() - prepared[i].at > FILES_MS) prepared.splice(i, 1);
    if (prepared.length > 100) prepared.splice(0, prepared.length - 100);
    if (!sendListeners.size || typeof text !== "string") return "";
    const w = waiting.get(channelId);
    let again = false;
    if (w) {
        if (w.typed.trim() === text.trim()) {
            entering = w;
            if (w.state === "pending" && w.pending && !w.pending.live()) w.pending.skip();   // never held for one that is off
            // Still at work: one waiting send per channel. Past its deadline it is gone: the core cut it
            // off in the background (its timer is gone with it), so it would hold the text for good.
            const gone = w.state === "pending" && nowMs() >= w.deadline;
            if (w.state === "pending" && !gone) return "HOLD";
            waiting.delete(channelId);
            if (gone) {
                const o = slowest(w);
                console.warn(`[MessageEvents] the check at Enter was cut off${o ? ` in ${o}` : ""}; checked again`);
                toast(`${o ? C.shownName(o) : "A plugin"} took too long to check the message. Checking it again.`, "failure");
            }
            // through: this Enter sends it (however long after), unless a listener that ran was
            // switched off (or off and on) since: then a fresh run below, and its note says so
            if (!gone && stands(w.ran)) {
                if (w.entry) rememberEnter({ ...w.entry, at: nowMs() });
                return "";
            }
            again = true;
        } else waiting.delete(channelId);   // other text: what was checked doesn't count (a late answer is dropped)
    }
    const run = newRun(text, channelId);
    run.again = again;
    entering = run;
    const out = step(run, 0, true);
    if (out === "WAIT") return "HOLD";   // a protecting listener is still at work: kept in the box meanwhile
    if (out === "CANCEL") return "CANCEL";
    if (run.entry) rememberEnter(run.entry);
    return "";
}
C.preSendAtEnter = preSend;
// preSend was cut off by the core (a listener ran over its time): what it began is dropped; with a
// protecting listener the message stays in the box (it may not have had its turn), else it goes
// and all listeners run on the request.
C.preSendAtEnterStuck = () => {
    const g = [...sendListeners].find(guarding);
    if (!g) return false;
    if (entering) drop(entering);
    const o = slowest(entering) ?? C.ownerOf(g);
    entering = null;
    if (C.protects(o)) notSent(o, "took too long");
    else {
        console.warn(`[MessageEvents] ${o} took too long at Enter; not sent, as not every check may have run`);
        toast(`Not sent: ${C.shownName(o)} took too long. Try again.`, "failure");
    }
    return true;
};

// The request of a message preSend began: what its listeners at Enter changed goes into the body
// first (this handler runs before all others: cinderFirst), and they are not asked again.
const ranAtEnter = new WeakMap();   // a request's info -> the listeners that ran at Enter
const carriedAtEnter = new WeakMap();   // a request's info -> listener -> its answer at Enter, for those that run here all the same
function enterSend(body, info) {
    if (!prepared.length || typeof body?.content !== "string") return;
    const channelId = info.path.split("/")[2], t = body.content.trim();
    // The text as the listeners got it ("@silent " off, as Phoenix sends it), or as typed: then
    // Phoenix kept the prefix after all, and it goes back in front, without the flag (raw).
    const keptFor = body.attachments?.length ? FILES_MS : PREPARED_MS;
    const ok = e => e.channelId === channelId && nowMs() - e.at <= keptFor;
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const matches = e => ok(e) && (e.plain.trim() === t || (e.silent && e.typed.trim() === t));
    let i = prepared.findIndex(e => matches(e) && e.uploads && attachments.some(a => e.uploads.has(a?.uploaded_filename)));
    if (i < 0) {
        for (let j = prepared.length - 1; j >= 0; j--) {
            const e = prepared[j];
            if (matches(e) && (!attachments.length || !e.uploads)) { i = j; break; }
        }
    }
    const raw = i >= 0 && prepared[i].plain.trim() !== t;
    if (i === -1) return;
    const e = prepared.splice(i, 1)[0];
    if (!stands(e.ran)) return;   // stale: all listeners run on the request, from what was typed
    // The first answer that doesn't hold for this body (it read as none what the message has, or it
    // sets the reply or the stickers): the message as it was before it goes in, the ones before it
    // are done; it is asked again here, and the ones after it give their answers from Enter (reuse)
    // unless that changed the message they were given.
    const k = e.steps.findIndex(x => x.again || !fits(x.c.rd, body));
    const done = k === -1 ? e.steps : e.steps.slice(0, k), state = k === -1 ? e.state : e.steps[k].before;
    ranAtEnter.set(info, new Set(done.map(x => x.l)));
    for (const x of done) info.finished?.(C.ownerOf(x.l));   // (js/cinder.js owed(): done at Enter)
    const answers = new Map();
    if (k !== -1) for (const x of e.steps.slice(k + 1)) answers.set(x.l, x);
    if (e.carry) answers.set(e.carry.l, e.carry);
    if (answers.size) carriedAtEnter.set(info, answers);
    // Enter knew neither tts nor the flags (it saw them as off): the request's own stay, with what the
    // listeners there turned on ("@silent", a TTS message held or cancelled and sent again).
    const out = { ...body, content: state.m.content, tts: !!state.m.tts || !!body.tts };
    let flags = (body.flags ?? 0) | (state.o.flags ?? 0);
    if (raw) { out.content = "@silent " + out.content; if (!((body.flags ?? 0) & SILENT)) flags &= ~SILENT; }
    if (flags) out.flags = flags; else delete out.flags;
    if (!sameMentions(state.o.allowedMentions, DEFAULT_MENTIONS())) {
        const before = body.allowed_mentions ?? { parse: ["users", "roles", "everyone"], replied_user: true };
        out.allowed_mentions = { ...before, parse: [...state.o.allowedMentions.parse ?? []], replied_user: state.o.allowedMentions.repliedUser };
    }
    return out;
}
enterSend.cinderFirst = true;

// A message or an edit in a shape Cinder can't read is held as a post or a command is (hold, below).
// Both hosts hand over what Phoenix's JSON encoder made, or "" (no body, or a stream: not held), so
// Phoenix's own messages (replies, files, stickers, polls, forwards, voice messages) are objects.
// An edit without text (content missing or null: one that only hides embeds) isn't odd.
const EDIT_KEY = "req:PATCH /channels/:id/messages/:id";
const bodyOdd = body => body === "" ? "" : typeof body === "string" ? "not plain JSON"
    : !body || typeof body !== "object" || Array.isArray(body) ? "not a JSON object" : "";
const editOdd = body => bodyOdd(body) || (body && body.content != null && typeof body.content !== "string" ? "a text that isn't text" : "");
const sendChecked = onSend(guarding), editChecked = onEdit(guarding);
const guardSend = (body, info) => {
    const odd = bodyOdd(body);
    if (odd) return hold(SEND_KEY, "a message", odd, body);
    if (body && typeof body.payload_json === "string") tell(SEND_KEY, "a message", "a message inside payload_json");
    return sendChecked(body, info);
};
const guardEdit = (body, info) => { const odd = editOdd(body); return odd ? hold(EDIT_KEY, "an edit", odd, body, editListeners) : editChecked(body, info); };
// (the name of the first protecting plugin with a listener, or "")
const firstGuard = set => { for (const l of set) if (guarding(l)) return C.ownerOf(l); return ""; };
guardSend.cinderProtects = () => firstGuard(sendListeners);
guardEdit.cinderProtects = () => firstGuard(editListeners);
// (the protecting plugins with a listener: js/cinder.js owed())
const guardsOf = set => [...new Set([...set].filter(guarding).map(l => C.ownerOf(l)))];
// For the body as it came (null: not JSON): none when the interceptor leaves it alone (onSend, onEdit).
guardSend.cinderGuards = body => body && typeof body === "object" ? guardsOf(sendListeners) : [];
guardEdit.cinderGuards = body => body && typeof body === "object" && typeof body.content === "string" ? guardsOf(editListeners) : [];

// ---- forum posts and slash commands (#408) ------------------------------------------------------
// The protecting listeners (definePlugin({ protects })) check these too; ordinary ones aren't asked
// there, as in Vencord, which runs none of them for either. What must not go is stopped as a message
// is (js/cinder.js: a host that can stop a request stops it, the desktop core refuses it, with a
// toast that names the plugin).
// A forum post: POST /channels/:id/threads with its first message in body.message (the channel is
// the forum). The listeners get that message as they get one sent in a channel, with the same rules:
// their changes count, a cancel, a failure or a timeout stops the post. Not given to them: its title
// (body.name) and tags. A thread without a message of its own (made from a message, or one whose
// first message is sent after it, as an ordinary message: checked as one) is left alone.
const THREAD_KEY = "req:POST /channels/:id/threads";
const threadMessage = body => !!body && typeof body === "object" && !!body.message && typeof body.message === "object" && !Array.isArray(body.message);
// The handlers work on the message; info.progress (what a timeout sends) gets the whole body. One view
// per request, the same for every handler of it (enterSend's ranAtEnter is kept by it).
const views = new WeakMap();
function viewOf(info, whole) {
    let v = views.get(info);
    if (!v) {
        v = { ...info, progress: m => info.progress?.({ ...v.whole, message: m }) };
        views.set(info, v);
    }
    v.whole = whole;
    return v;
}
const inThread = h => (body, info) => {
    if (!threadMessage(body)) return;
    return thenDo(h(body.message, viewOf(info, body)), out => out === undefined || out === C.CANCEL ? out : { ...body, message: out });
};
// (Should the core's Enter hook see a forum post's text, what ran there counts as for a message:
// enterSend, on the post's message, first.)
const enterThread = inThread(enterSend);
enterThread.cinderFirst = true;
// A body in a shape Cinder doesn't know, which might carry a post's text where the listeners don't see
// it: the kind of the problem, or "". (Never the content: only the kind is logged.)
const POST_FIELDS = ["content", "attachments", "sticker_ids", "embeds", "message_reference"];
// (a field that can't carry a text: left out, null, "" or an empty list, as an encoder may write it)
const empty = v => v == null || v === "" || (Array.isArray(v) && v.length === 0);
function threadOdd(body) {
    if (body === "" || body == null) return "";   // (a stream; null: cinderGuards' "not JSON", guardThread holds it)
    if (typeof body !== "object") return "not plain JSON";
    if (threadMessage(body)) return "";
    if (body.message !== undefined && body.message !== null) return "its message isn't an object";
    if (POST_FIELDS.some(k => !empty(body[k]))) return "a message's fields beside it, not in it";
    return "";
}
const postInThread = inThread(onSend(guarding, THREAD_KEY));
const guardThread = (body, info) => {
    if (body === "") return hold(THREAD_KEY, "a forum post", "", body);
    if (body === null) return hold(THREAD_KEY, "a forum post", "not plain JSON", body);
    const odd = threadOdd(body);
    if (odd) return hold(THREAD_KEY, "a forum post", odd, body);
    if (Array.isArray(body)) tell(THREAD_KEY, "a forum post", "a list");
    else if (body && typeof body.payload_json === "string") tell(THREAD_KEY, "a forum post", "a post inside payload_json");
    return postInThread(body, info);
};
guardThread.cinderProtects = () => firstGuard(sendListeners);
guardThread.cinderGuards = body => threadMessage(body) || threadOdd(body) ? guardsOf(sendListeners) : [];
// (whether a send listener has something to check in it: js/cinder.js down(), a protecting plugin
// that is on but not running holds back only these)
guardThread.cinderChecks = body => body === null || !!(threadMessage(body) || threadOdd(body));

// A message, an edit, a post or a command that may hold what a protecting listener checks, in a
// shape Cinder can't read: held (stopped, or refused on the desktop) while a protecting listener
// is on, never sent unchecked. Logged once per kind of problem, with the kind only.
const oddTold = new Set();
// Shapes Phoenix isn't known to send, that go out unchecked: one line with the kind, while a
// protecting listener is on (never held: nothing in them is known to be a text).
function tell(key, what, kind) {
    if (!firstGuard(sendListeners) || oddTold.has(`${key} ${kind}`)) return;
    oddTold.add(`${key} ${kind}`);
    console.warn(`[MessageEvents] ${what} in a shape Cinder doesn't know (${kind}): went out unchecked`);
}
// An empty body is one the core can't see (sent as a stream): it can't be held there either, so it
// is only logged.
function hold(key, what, kind, body, set = sendListeners) {
    const o = firstGuard(set);
    if (!o) return undefined;
    const unseen = body === "";
    if (!oddTold.has(`${key} ${unseen ? "unseen" : kind}`)) {
        oddTold.add(`${key} ${unseen ? "unseen" : kind}`);
        console.warn(unseen ? `[MessageEvents] ${what} whose body Cinder can't see went out unchecked`
            : `[MessageEvents] ${what} in a shape Cinder doesn't know (${kind}): held, as protecting plugins are on`);
    }
    if (unseen) return undefined;
    return C.protectFailed(o, key, "couldn't check it (a shape Cinder doesn't know)") ? C.CANCEL : undefined;
}

// A slash command: POST /interactions of type 2. Each text option (type 3, in subcommands too) goes
// through the protecting listeners as a message's text would: messageObj.content is what was typed
// into it, options.command ({ name, option }: Cinder extra) says where. Checked, never changed: the
// text is the bot's command's, and a changed one can break it, so a listener that changes it stops
// the command (its plugin is named), as a cancel, a failure or a timeout does. Not checked: what goes
// to the bot while a command is typed (its suggestions, type 4), a bot's forms (type 5), and a
// command Cinder can't read: held while a protecting listener is on (hold(), logged once per kind).
const COMMAND_KEY = "req:POST /interactions";
const OPTION_TYPES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
// { texts, odd }: a type 2 command's text options, and the kind of a shape Cinder doesn't know ("").
// Other types (a button, a form, suggestions while typing) have neither.
function commandParts(body) {
    const texts = [];
    if (body === "" || body == null) return { texts, odd: "" };   // (a stream; null: cinderGuards' "not JSON", guardCommand holds it)
    if (typeof body !== "object") return { texts, odd: "not plain JSON" };
    if (typeof body.payload_json === "string") return { texts, odd: "a command inside payload_json" };
    if (body.type !== 2) return { texts, odd: "" };
    if (!body.data || typeof body.data !== "object") return { texts, odd: "no data" };
    let odd = "";
    const walk = (opts, name, depth) => {
        if (opts == null) return;
        if (!Array.isArray(opts)) { odd ||= "options that aren't a list"; return; }
        if (depth > 3) { odd ||= "subcommands deeper than Discord allows"; return; }
        for (const o of opts) {
            if (!o || typeof o !== "object") { odd ||= "an option that isn't an object"; continue; }
            // (a type Discord adds later: held only when what is in it could be a text)
            if (!OPTION_TYPES.has(o.type)) {
                if (!(o.value == null || o.value === "" || typeof o.value === "number" || typeof o.value === "boolean") || o.options != null)
                    odd ||= "an option without a known type";
                continue;
            }
            if (o.type === 1 || o.type === 2) walk(o.options, `${name} ${o.name ?? ""}`, depth + 1);
            else if (o.type === 3) {
                if (typeof o.value === "string") texts.push({ name, option: String(o.name ?? ""), value: o.value });
                else if (o.value != null) odd ||= "a text option whose value isn't text";
            }
        }
    };
    walk(body.data.options, String(body.data.name ?? ""), 0);
    return { texts, odd };
}
const commandTexts = body => commandParts(body).texts;
function guardCommand(body, info) {
    if (![...sendListeners].some(guarding)) return;
    if (body === "") return hold(COMMAND_KEY, "a slash command", "", body);
    if (body === null) return hold(COMMAND_KEY, "a slash command", "not plain JSON", body);
    if (Array.isArray(body)) return tell(COMMAND_KEY, "a slash command", "a list");
    const { texts, odd } = commandParts(body);
    if (odd) return hold(COMMAND_KEY, "a slash command", odd, body);
    if (!texts.length) return;
    const { isAnswered, running, guardsLeft, finished, cancelledBy } = info;
    const channelId = String(body.channel_id ?? ""), channel = ChannelStore.getChannel(channelId);
    const files = Array.isArray(body.data.attachments) && body.data.attachments.length > 0;
    let at = null, changed = null;
    const over = () => !!changed || !!isAnswered?.();
    const last = texts.length - 1;
    const one = j => {
        const t = texts[j];
        const fresh = () => {
            const m = { content: t.value, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
            const o = { allowedMentions: DEFAULT_MENTIONS(), flags: 0, location: "slash_command", command: { name: t.name, option: t.option } };
            const props = { content: m.content, channel, hasStickers: false, hasAttachments: files, openWarningPopout() { } };
            return { m, o, args: [channelId, m, o, props] };
        };
        // (only the text counts: a listener that changed it has the command stopped)
        const keep = c => { if (!changed && c.m.content !== t.value) changed = at ?? "a plugin"; };
        // Not done before the last text: at the time limit, one still to come is named (js/cinder.js
        // unguarded), and no plugin counts as finished until it checked every text (owed).
        const left = guardsLeft && (f => guardsLeft(() => f() ?? (j < last ? (firstGuard(sendListeners) || null) : null)));
        return run(sendListeners, "MessageSendHandler", fresh, keep, over, () => { }, o => { at = o; running?.(o); },
            COMMAND_KEY, guarding, left, j === last ? finished : undefined, undefined, cancelledBy);
    };
    const from = j => j > last ? false : thenDo(one(j), stop => stop || changed ? true : from(j + 1));
    return thenDo(from(0), stop => {
        if (!stop || isAnswered?.()) return undefined;
        if (changed && !C.protectFailed(changed, COMMAND_KEY, "would change what was typed into the command (it goes to the bot as typed)",
            "Change the text.")) return undefined;
        return C.CANCEL;
    });
}
guardCommand.cinderProtects = () => firstGuard(sendListeners);
guardCommand.cinderGuards = body => { const c = commandParts(body); return c.texts.length || c.odd ? guardsOf(sendListeners) : []; };
guardCommand.cinderChecks = body => { if (body === null) return true; const c = commandParts(body); return !!(c.texts.length || c.odd); };
// (a protecting plugin that is down holds these back: every message; an edit unless it has no text
// at all, as one that only hides embeds)
guardSend.cinderChecks = () => true;
guardEdit.cinderChecks = body => !(body && typeof body === "object" && !Array.isArray(body) && body.content == null);
addHttpInterceptor("request", "POST /channels/:id/messages", enterSend);
addHttpInterceptor("request", "POST /channels/:id/messages", guardSend);
addHttpInterceptor("request", "POST /channels/:id/messages", onSend(ordinary));
addHttpInterceptor("request", "PATCH /channels/:id/messages/:id", guardEdit);
addHttpInterceptor("request", "PATCH /channels/:id/messages/:id", onEdit(ordinary));
addHttpInterceptor("request", "POST /channels/:id/threads", enterThread);
addHttpInterceptor("request", "POST /channels/:id/threads", guardThread);
addHttpInterceptor("request", "POST /interactions", guardCommand);

export function addMessagePreSendListener(listener) { sendListeners.add(C.claim(listener)); return listener; }
export function addMessagePreEditListener(listener) { editListeners.add(C.claim(listener)); return listener; }
export function removeMessagePreSendListener(listener) { return sendListeners.delete(listener); }
export function removeMessagePreEditListener(listener) { return editListeners.delete(listener); }

C.removed?.add(name => { for (const set of [sendListeners, editListeners]) for (const l of [...set]) if (C.isOf(l, name)) set.delete(l); });

// Message clicks: called with (message, channel, event) after the plugins' onMessageClick, for the
// clicks those get (core: __cinder.messageClick).
const clickListeners = C.messageClickListeners;
export function addMessageClickListener(listener) { clickListeners.add(C.claim(listener)); return listener; }
export function removeMessageClickListener(listener) { return clickListeners.delete(listener); }

// definePlugin({ onBeforeMessageSend, onBeforeMessageEdit }), registered while the plugin runs
// (onMessageClick is called by the core itself).
// (what each start added, kept here and not on the plugin: a second copy of this module, as in a
// test bundle, keeps its own, so stop always takes away what that copy's start added)
const added = new WeakMap();
const field = (p, name, add) => { const fn = C.listenerOf(p, name); return fn ? add(fn) : null; };
globalThis.__cinder.pluginHooks.add({
    start(p) {
        added.set(p, {
            send: field(p, "onBeforeMessageSend", addMessagePreSendListener),
            edit: field(p, "onBeforeMessageEdit", addMessagePreEditListener),
        });
    },
    stop(p) {
        const a = added.get(p);
        added.delete(p);
        if (a?.send) removeMessagePreSendListener(a.send);
        if (a?.edit) removeMessagePreEditListener(a.edit);
    },
});
