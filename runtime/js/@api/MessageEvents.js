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

// A deep copy of what a listener may change (plain data: text, flags, mention and sticker lists,
// the reply target).
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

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
function run(listeners, what, fresh, keep, over, done, running, key, pick, left, finished) {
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
    const once = i => { if (rerun.has(i) || !current(i)) return false; rerun.add(i); return true; };
    const from = i => {
        for (; i < list.length; i++) {
            at = i;
            if (over()) return false;   // answered already: nothing done now has an effect
            const l = current(i);
            if (!l) continue;   // its plugin stopped meanwhile
            const st = C.startOf(owner(l));
            const c = fresh();
            try {
                running(owner(l));
                let r = C.callOwned(l, undefined, ...c.args);   // under the owner that added it
                if (waits) {
                    const got = settle(r);
                    if (!live(l, st)) { if (once(i)) i--; continue; }   // switched off meanwhile (on again: once more)
                    if (!got.ok) { if (lost(l, st, "failed or took too long")) return true; continue; }
                    r = got.value;
                } else if (r && typeof r.then === "function") {
                    const after = v => {
                        if (over()) return false;
                        if (!live(l, st)) return from(once(i) ? i : i + 1);   // switched off meanwhile: left out (on again: once more)
                        if (cancelled(v)) return true;
                        keep(c); finished?.(owner(l)); done();
                        return from(i + 1);
                    };
                    return Promise.resolve(r).then(after, e => {
                        console.error("[MessageEvents] listener failed", e);
                        if (over()) return false;
                        if (!live(l, st)) return from(once(i) ? i : i + 1);
                        if (lost(l, st, "failed")) return true;
                        return from(i + 1);
                    });
                }
                if (cancelled(r)) return true;
                keep(c); finished?.(owner(l)); done();
            } catch (e) {
                console.error(`[MessageEvents] ${what}: Listener encountered an unknown error\n`, e);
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
const onSend = pick => (body, { path, isAnswered, progress, running, guardsLeft, finished }) => {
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
    const keep = c => { state.m = c.m; state.o = c.o; };
    const done = () => progress?.(sendBody(body, state.m, state.o));
    return thenDo(run(sendListeners, "MessageSendHandler", fresh, keep, isAnswered ?? (() => false),
        done, o => running?.(o), "req:POST /channels/:id/messages", pick, guardsLeft, finished),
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

const onEdit = pick => (body, { path, isAnswered, progress, running, guardsLeft, finished }) => {
    if (![...editListeners].some(pick) || typeof body !== "object" || !body || typeof body.content !== "string") return;
    const [, , channelId, , messageId] = path.split("/");
    const state = { m: { content: body.content, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] } };
    const fresh = () => { const m = clone(state.m); return { m, args: [channelId, messageId, m] }; };
    const keep = c => { state.m = c.m; };
    const done = () => progress?.({ ...body, content: state.m.content });
    return thenDo(run(editListeners, "MessageEditHandler", fresh, keep, isAnswered ?? (() => false),
        done, o => running?.(o), "req:PATCH /channels/:id/messages/:id", pick, guardsLeft, finished),
    cancelled => cancelled ? C.CANCEL : { ...body, content: state.m.content });
};

const guardSend = onSend(guarding), guardEdit = onEdit(guarding);
// (the name of the first protecting plugin with a listener, or "")
const firstGuard = set => { for (const l of set) if (guarding(l)) return C.ownerOf(l); return ""; };
guardSend.cinderProtects = () => firstGuard(sendListeners);
guardEdit.cinderProtects = () => firstGuard(editListeners);
// (the protecting plugins with a listener: js/cinder.js owed())
const guardsOf = set => [...new Set([...set].filter(guarding).map(l => C.ownerOf(l)))];
// For the body as it came (null: not JSON): none when the interceptor leaves it alone (onSend, onEdit).
guardSend.cinderGuards = body => body && typeof body === "object" ? guardsOf(sendListeners) : [];
guardEdit.cinderGuards = body => body && typeof body === "object" && typeof body.content === "string" ? guardsOf(editListeners) : [];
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
// (what each start added, kept here and not on the plugin: a second copy of this module, as in a
// test bundle, keeps its own, so stop always takes away what that copy's start added)
const added = new WeakMap();
globalThis.__cinder.pluginHooks.add({
    start(p) {
        added.set(p, {
            send: p.onBeforeMessageSend ? addMessagePreSendListener(p.onBeforeMessageSend.bind(p)) : null,
            edit: p.onBeforeMessageEdit ? addMessagePreEditListener(p.onBeforeMessageEdit.bind(p)) : null,
        });
    },
    stop(p) {
        const a = added.get(p);
        added.delete(p);
        if (a?.send) removeMessagePreSendListener(a.send);
        if (a?.edit) removeMessagePreEditListener(a.edit);
    },
});
