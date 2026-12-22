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
// Cinder extra: options.flags (message flags, e.g. 1 << 12 = silent) can be changed too.
import { addHttpInterceptor } from "@api/Http";
import { ChannelStore } from "cinder/stores";

const N = globalThis.__native;
const C = globalThis.__cinder;
const sendListeners = new Set();
const editListeners = new Set();

function settle(v) {
    if (!v || typeof v.then !== "function") return v;
    let out, done = false;
    v.then(r => { out = r; done = true; }, e => { done = true; console.error("[MessageEvents] listener failed", e); });
    N.runJobs();
    const until = Date.now() + 5000;
    while (!done && Date.now() < until) N.waitIO(50);
    if (!done) console.warn("[MessageEvents] async listener did not finish within 5 s; sent without its changes");
    return out;
}

const toCamelRef = r => r && { channelId: r.channel_id, messageId: r.message_id, guildId: r.guild_id, type: r.type, failIfNotExists: r.fail_if_not_exists };

// Runs the listeners in order. True when one cancelled the message: that is final, the ones after it
// aren't asked (what the host does with it: js/cinder.js httpStep). Where the host can't wait inside
// the request, an async listener makes this a promise of that, and the listeners after it run when
// it is done; once the host has its answer (over(): the time is up), no other listener starts.
// save() keeps what listeners may change and returns a function that puts it back.
function run(listeners, args, what, save, over) {
    const list = [...listeners];
    const waits = C.host.has("wait");
    const cancelled = r => !!r?.cancel;
    const from = i => {
        for (; i < list.length; i++) {
            if (over()) return false;   // answered already: nothing done now has an effect
            const l = list[i];
            if (!listeners.has(l)) continue;   // its plugin stopped meanwhile
            try {
                const undo = waits ? null : save();
                let r = C.callOwned(l, undefined, ...args);   // under the owner that added it
                if (waits) r = settle(r);
                else if (r && typeof r.then === "function") {
                    const next = i + 1;
                    const after = v => {
                        if (over()) return false;
                        if (!listeners.has(l)) { undo(); return from(next); }   // switched off while it worked: left out
                        return cancelled(v) || from(next);
                    };
                    return Promise.resolve(r).then(after, e => {
                        console.error("[MessageEvents] listener failed", e);
                        undo();
                        return from(next);
                    });
                }
                if (cancelled(r)) return true;
            } catch (e) {
                console.error(`[MessageEvents] ${what}: Listener encountered an unknown error\n`, e);
            }
        }
        return false;
    };
    return from(0);
}
const thenDo = (r, f) => r && typeof r.then === "function" ? r.then(f) : f(r);

function onSend(body, { path, isAnswered }) {
    if (!sendListeners.size || typeof body !== "object" || !body) return;
    const channelId = path.split("/")[2];
    const messageObj = { content: body.content ?? "", tts: !!body.tts, validNonShortcutEmojis: [], invalidEmojis: [] };
    const options = {
        messageReference: toCamelRef(body.message_reference),
        // Discord's default when a client sends none: everything pings, replies ping the author.
        allowedMentions: body.allowed_mentions
            ? { parse: body.allowed_mentions.parse ?? [], repliedUser: body.allowed_mentions.replied_user ?? true }
            : { parse: ["users", "roles", "everyone"], repliedUser: true },
        stickerIds: body.sticker_ids,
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
        return () => {
            Object.assign(messageObj, { content, tts });
            Object.assign(options, { flags, allowedMentions: mentions });
        };
    };
    return thenDo(run(sendListeners, [channelId, messageObj, options, props], "MessageSendHandler", save, isAnswered ?? (() => false)),
        cancelled => cancelled ? C.CANCEL : sendBody(body, messageObj, options));
}

function sendBody(body, messageObj, options) {
    const out = { ...body, content: messageObj.content, tts: messageObj.tts };
    if (options.flags) out.flags = options.flags; else delete out.flags;
    const am = options.allowedMentions;
    const before = body.allowed_mentions ?? { parse: ["users", "roles", "everyone"], replied_user: true };
    if (am && (am.repliedUser !== (before.replied_user ?? true) || JSON.stringify(am.parse) !== JSON.stringify(before.parse ?? []))) {
        out.allowed_mentions = { ...before, parse: am.parse, replied_user: am.repliedUser };
    }
    return out;
}

function onEdit(body, { path, isAnswered }) {
    if (!editListeners.size || typeof body !== "object" || !body || typeof body.content !== "string") return;
    const [, , channelId, , messageId] = path.split("/");
    const messageObj = { content: body.content, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
    const save = () => { const content = messageObj.content; return () => { messageObj.content = content; }; };
    return thenDo(run(editListeners, [channelId, messageId, messageObj], "MessageEditHandler", save, isAnswered ?? (() => false)),
        cancelled => cancelled ? C.CANCEL : { ...body, content: messageObj.content });
}

addHttpInterceptor("request", "POST /channels/:id/messages", onSend);
addHttpInterceptor("request", "PATCH /channels/:id/messages/:id", onEdit);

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
