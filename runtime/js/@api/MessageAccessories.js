/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/MessageAccessories.tsx. Elements under a message (below its text and
// attachments), e.g. Translate's translation or MessageLinkEmbeds' embeds.
// On Phoenix they are drawn by Cinder's UI slots (cinder/ui.js, ui/ui_inject.cpp): every message
// row has a slot "message:<id>", filled for the messages of the open channel that are on screen and for its
// newest. They line up with the message text, as Discord's do.
// Cinder: an accessory added with { top: true } (MessageLogger's edit history) is drawn above the
// message text instead, under the author, where Vencord's MessageLogger draws it: the slot
// "message-top:<id>" (ui/message_top.cpp, platform/mac/message_top_mac.cpp). Until that slot has
// drawn on this build it is drawn under the message like the others.
import { addSlotProvider, removeSlotProvider, owned } from "cinder/ui";
import { ChannelStore, MessageStore, channelsOnScreen } from "cinder/stores";

export const accessories = new Map();   // identifier -> { render, position, top }
const N = globalThis.__native;
const C = globalThis.__cinder;

// Every pass asks every plugin about each message, under the JS lock that Discord's own drawing can wait for, and there is
// one a second. So not all of an open channel's (up to 500): those drawn last, and the newest for the rest.
const MESSAGES = 80;
const DRAWN = 50;         // so many of them by what was drawn last: what is on screen and a few screens around it
const KEPT = 3;           // so many channels that were left keep theirs
const TEXT_INSET = 72;    // a message's text starts this far from the row's left edge

export function addMessageAccessory(identifier, render, position, options) {
    // Rendered, and its handlers run, under the owner that added it (js/cinder.js "owners").
    accessories.set(identifier, { render: C.claim(render), position, top: !!options?.top });
    sync();
}

C.removed?.add(name => { for (const [id, a] of [...accessories]) if (C.isOf(a.render, name)) removeMessageAccessory(id); });
export function removeMessageAccessory(identifier) {
    accessories.delete(identifier);
    sync();
}

// Vencord's patch hook; Cinder renders through the slot provider below.
export function _modifyAccessories(elements, props) {
    for (const [key, accessory] of sorted()) {
        try { elements.push(owned(C.callOwned(accessory.render, undefined, props), C.ownerOf(accessory.render))); } catch (e) { globalThis.__cinder.report?.(`${key} message accessory`, e); }
    }
    return elements;
}

function sorted() {
    return [...accessories.entries()].sort(([, a], [, b]) => (a.position ?? Infinity) - (b.position ?? Infinity));
}

// What the channels that were on screen last had, as it was then: Phoenix draws a channel you go back to before anything
// here runs, and without these its messages were drawn bare first. They are looked at again as soon as it is open.
const left = new Map();   // channel id -> its slots, the one left last at the end

// The provider is the API's own, no plugin's (even when added from one's start()).
const provide = C.unowned(function provide() {
    if (!accessories.size) return new Map();
    // (a thread beside the open channel has messages of its own)
    const open = channelsOnScreen();
    looked = new Set();
    for (const id of open) {
        const now = slotsOf(id);
        left.delete(id);
        if (now.size) left.set(id, now);
    }
    const others = [...left.keys()].filter(id => !open.includes(id));
    for (const id of others.slice(0, -KEPT)) left.delete(id);
    return new Map([...left.values()].flatMap(slots => [...slots]));
});

const drawn = () => (N?.drawnMessages?.() ?? []).slice(0, DRAWN);
let looked = new Set();   // the messages of the last pass, by id

// The newest have theirs before they are drawn; the older ones when Discord draws them. What was drawn last comes at the
// end, so a plugin that loads something for one message after the other (MessageLinkEmbeds) begins with what is on screen.
function messagesOf(channel) {
    const all = MessageStore.getMessages(channel).toArray();
    if (all.length <= MESSAGES) return all;
    const list = new Set(drawn().map(id => MessageStore.getMessage(channel, id)).filter(Boolean));
    for (let i = all.length - 1; i >= 0 && list.size < MESSAGES; i--) list.add(all[i]);
    return [...list].reverse();
}
// One was drawn that the last pass left out. Scrolling in the newest messages never starts a pass.
const drawnAnew = () => channelsOnScreen().some(channel => drawn().some(id => !looked.has(id) && MessageStore.getMessage(channel, id)));
C.messagesDrawn = () => { if (accessories.size) C.uiSchedule?.(false, "MESSAGES_DRAWN"); };

function slotsOf(channel) {
    const out = new Map(), list = messagesOf(channel);
    const topSlot = !!N?.messageTopSlot?.(), all = sorted();
    for (const message of list) {
        looked.add(message.id);
        const props = { message, channel: ChannelStore.getChannel(message.channel_id), compact: false };
        const items = [], top = [];
        for (const [key, accessory] of all) {
            try {
                const el = C.callOwned(accessory.render, undefined, props);
                if (el != null && el !== false) (accessory.top && topSlot ? top : items).push(owned(el, C.ownerOf(accessory.render)));
            } catch (e) { globalThis.__cinder.report?.(`${key} message accessory`, e); }
        }
        // Inside the message's content column: already at the text's inset.
        if (top.length) out.set(`message-top:${message.id}`, () => ({
            type: "div",
            props: { style: { display: "flex", flexDirection: "column", paddingBottom: 2, gap: 2 }, children: top },
        }));
        if (!items.length) continue;
        out.set(`message:${message.id}`, () => ({
            type: "div",
            props: { style: { display: "flex", flexDirection: "column", paddingLeft: TEXT_INSET, paddingRight: 16, paddingBottom: 4, gap: 4 }, children: items },
        }));
    }
    return out;
}

// The events that can change an accessory: about a message of the open channel, an edit or a deletion anywhere (an
// accessory can show a message of another channel), and what a plugin with an accessory handles itself. A plugin
// that has something new to show by itself asks for it, and once a second they are looked at anyway.
let handled = new Set();
const changes = (type, d) => type === "MESSAGES_DRAWN" ? drawnAnew() : handled.has(type) || type.startsWith("MESSAGE_") &&
    (type === "MESSAGE_UPDATE" || type.startsWith("MESSAGE_DELETE") || !d?.channel_id || channelsOnScreen().includes(d.channel_id));

let on = false, topWanted = false;
function sync() {
    left.clear();   // an accessory that is gone must not stay in a channel that isn't open
    const owners = new Set([...accessories.values()].map(a => C.ownerOf(a.render)));
    handled = new Set([...C.plugins ?? []].filter(p => owners.has(p.name)).flatMap(p => Object.keys(p.flux ?? {})));
    // The slot "message-top" (no id) tells ui/message_top.cpp there are accessories for above messages.
    const wantTop = [...accessories.values()].some(a => a.top);
    if (wantTop !== topWanted) { topWanted = wantTop; N?.uiSet?.("message-top", wantTop ? "{}" : ""); }
    if (accessories.size && !on) { addSlotProvider(provide, changes); on = true; }
    else if (!accessories.size && on) { removeSlotProvider(provide); on = false; }
    else globalThis.__cinder.uiSchedule?.();
}

// definePlugin({ renderMessageAccessory(props) {...} }), as Vencord's PluginManager wires it.
globalThis.__cinder.pluginHooks.add({
    start(p) { if (typeof p.renderMessageAccessory === "function") addMessageAccessory(p.name, props => p.renderMessageAccessory(props), 4); },
    stop(p) { if (typeof p.renderMessageAccessory === "function") removeMessageAccessory(p.name); },
});
