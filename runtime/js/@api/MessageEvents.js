/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's MessageEvents API on Phoenix: pre-send / pre-edit listeners run on the REST request
// that sends (POST /channels/:id/messages) or edits (PATCH /channels/:id/messages/:id) a message.
// Listeners may change messageObj.content / tts and options.allowedMentions. Async listeners are
// awaited, network included (fetch: Translate's auto-translate), for up to 5 seconds: the request
// waits for them (__native.waitIO). A listener that returns { cancel: true } stops the message: it
// isn't sent, and the listeners after it aren't asked (docs/host-contract.md "Cancelling"). Only
// where the host can stop a request (__cinder.host.full()); the desktop core can't yet, so there the
// message is sent, without that listener's changes, and that is logged.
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

// True when a listener cancelled the message and the host can stop it (then the others aren't asked).
function run(listeners, args, what) {
    for (const l of listeners) {
        try {
            const r = settle(C.callOwned(l, undefined, ...args));   // under the owner that added it
            if (r?.cancel) {
                if (C.host.full()) return true;
                console.warn(`[MessageEvents] ${what}: cancelled, but this host can't stop a message yet; it is sent`);
            }
        } catch (e) {
            console.error(`[MessageEvents] ${what}: Listener encountered an unknown error\n`, e);
        }
    }
    return false;
}

function onSend(body, { path }) {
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
    if (run(sendListeners, [channelId, messageObj, options, props], "MessageSendHandler")) return C.CANCEL;
    const out = { ...body, content: messageObj.content, tts: messageObj.tts };
    if (options.flags) out.flags = options.flags; else delete out.flags;
    const am = options.allowedMentions;
    const before = body.allowed_mentions ?? { parse: ["users", "roles", "everyone"], replied_user: true };
    if (am && (am.repliedUser !== (before.replied_user ?? true) || JSON.stringify(am.parse) !== JSON.stringify(before.parse ?? []))) {
        out.allowed_mentions = { ...before, parse: am.parse, replied_user: am.repliedUser };
    }
    return out;
}

function onEdit(body, { path }) {
    if (!editListeners.size || typeof body !== "object" || !body || typeof body.content !== "string") return;
    const [, , channelId, , messageId] = path.split("/");
    const messageObj = { content: body.content, tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
    if (run(editListeners, [channelId, messageId, messageObj], "MessageEditHandler")) return C.CANCEL;
    return { ...body, content: messageObj.content };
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
