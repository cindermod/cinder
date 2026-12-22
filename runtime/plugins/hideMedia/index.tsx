/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's HideMedia (formerly HideAttachments; Devs.Ven, Devs.c0nnorgg).
 * Vencord stops a hidden message's attachments, embeds, stickers and components from being drawn,
 * and shows "Media Hidden" in their place. Phoenix draws what it is sent, so a hidden message is
 * handed to it without them: new and edited messages, history, and a MESSAGE_UPDATE when you hide
 * or show one. Their originals are kept here (Cinder's stores hold the message as Phoenix got it),
 * so Show Media puts them back. The hover button becomes a message menu item ("Hide Media" /
 * "Show Media"), shown when the message or a forwarded one has media. Hidden messages are kept
 * by id in the DataStore under Vencord's key. On phones the message stays as Discord sent it and is only drawn
 * without its media (@api/MessageLooks).
 */

import { get, set } from "@api/DataStore";
import { addGatewayInterceptor } from "@api/Gateway";
import { messageLooks } from "@api/MessageLooks";
import { updateMessage } from "@api/MessageUpdater";
import { migratePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";
import { MessageStore } from "cinder/stores";

const KEY = "HideAttachments_HiddenIds";
const MEDIA = ["attachments", "embeds", "sticker_items", "components"] as const;

const looks = messageLooks("HideMedia");
const HIDDEN = { hide: true };
let hiddenMessages = new Set<string>();
// id -> the media fields as Discord sent them (the message and each forwarded snapshot), and
// the message's channel. Kept after Show Media too: the message menu gets the message from Cinder's
// native message cache, which after a restart only has the copy without media from the history
// fetch (a MESSAGE_UPDATE Cinder hands Phoenix doesn't reach it), so this is how it knows there is
// media to hide again.
const originals = new Map<string, { channelId: string; media: any; }>();

async function getHiddenMessages() {
    hiddenMessages = await get(KEY) ?? new Set();
    hook();
    return hiddenMessages;
}

// New and edited messages are only looked at while some message is hidden: every handler on
// MESSAGE_CREATE costs a parse of each message, so the plugin costs nothing until it is used.
let unhook: (() => void)[] = [];
function hook() {
    const want = hiddenMessages.size > 0 && !looks.here();
    if (want === unhook.length > 0) return;
    if (!want) { unhook.forEach(f => f()); unhook = []; return; }
    const fn = (d: any) => strip(d) ? d : undefined;
    unhook = [addGatewayInterceptor("MESSAGE_CREATE", fn), addGatewayInterceptor("MESSAGE_UPDATE", fn)];
}

const saveHiddenMessages = (ids: Set<string>) => set(KEY, ids);

migratePluginSettings("HideMedia", "HideAttachments");

const hasOwnMedia = (msg: any) => MEDIA.some(k => Array.isArray(msg?.[k]) && msg[k].length > 0);
export const hasMedia = (msg: any) => hasOwnMedia(msg) || (msg?.message_snapshots ?? []).some((s: any) => hasOwnMedia(s?.message));

const mediaOf = (msg: any) => Object.fromEntries(MEDIA.filter(k => k in (msg ?? {})).map(k => [k, msg[k]]));
const emptied = (msg: any) => Object.fromEntries(MEDIA.filter(k => k in (msg ?? {})).map(k => [k, []]));

// The message's media fields as Discord sent them, newest first (an edit or a late link preview
// of a hidden message replaces what it carries).
function remember(msg: any) {
    if (!hasMedia(msg)) return;
    const media = JSON.parse(JSON.stringify({ ...mediaOf(msg), ...(msg.message_snapshots ? { message_snapshots: msg.message_snapshots } : {}) }));
    const old = originals.get(msg.id);
    originals.set(msg.id, { channelId: msg.channel_id ?? old?.channelId, media: { ...old?.media, ...media } });
}

// `msg` without media, when it is hidden (changed in place). True if it changed.
export function strip(msg: any) {
    if (!msg?.id || !hiddenMessages.has(msg.id) || !hasMedia(msg)) return false;
    remember(msg);
    Object.assign(msg, emptied(msg));
    for (const s of msg.message_snapshots ?? []) if (s?.message) Object.assign(s.message, emptied(s.message));
    return true;
}

// Hands Phoenix a hidden message without its media (its media kept in `originals`).
function hideNow(channelId: string, messageId: string) {
    const raw = MessageStore.getRawMessage(channelId, messageId);
    if (!raw) return;
    remember(raw);
    const shown = { ...raw };
    strip(shown);
    updateMessage(channelId, messageId, { ...emptied(raw), ...(shown.message_snapshots ? { message_snapshots: shown.message_snapshots } : {}) });
}

// One after the other: each reads the saved list and saves it again, and none may forget what the one before hid.
let last: Promise<unknown> = Promise.resolve();
const toggleHide = (channelId: string, messageId: string) => last = last.then(() => toggle(channelId, messageId)).catch(() => { });
async function toggle(channelId: string, messageId: string) {
    const ids = await getHiddenMessages();
    if (looks.here()) {
        const hide = !ids.delete(messageId);
        if (hide) ids.add(messageId);
        looks.set(messageId, hide ? HIDDEN : null);
        return saveHiddenMessages(ids);
    }
    if (!ids.delete(messageId)) {
        ids.add(messageId);
        hideNow(channelId, messageId);
    } else {
        const kept = originals.get(messageId);
        if (kept) updateMessage(channelId, messageId, kept.media);
    }

    hook();
    await saveHiddenMessages(ids);
}

export default definePlugin({
    name: "HideMedia",
    description: "Hide attachments and embeds for individual messages via hover button",
    tags: ["Chat", "Appearance"],
    authors: [Devs.Ven, Devs.c0nnorgg],
    readsMessages: true,
    requires: ["message.look"],
    protects: ["pictures"],   // on phones: blurred until this has said which messages

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !hasMedia(message) && !originals.has(message.id)) return;
            const isHidden = hiddenMessages.has(message.id);
            children.push(
                <Menu.MenuItem
                    id="vc-hide-media"
                    label={isHidden ? "Show Media" : "Hide Media"}
                    icon={isHidden ? "Eye" : "EyeSlash"}
                    action={() => toggleHide(message.channel_id, message.id)}
                />
            );
        },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any) {
            if (!Array.isArray(body) || looks.here()) return;
            let any = false;
            for (const m of body) any = strip(m) || any;
            return any ? body : undefined;
        },
    },

    renderMessageAccessory({ message }: any) {
        if (!message?.id || !hiddenMessages.has(message.id) || !(looks.here() ? hasMedia(message) : originals.has(message.id))) return null;
        return (
            <span style={{ color: "var(--text-muted)", fontStyle: "italic", fontWeight: 400, marginTop: message.content ? 8 : 0 }}>
                Media Hidden
            </span>
        );
    },

    // Turned back on: the hidden messages it handed back on stop are hidden again, as Vencord's
    // patch hides them again.
    async start() {
        await getHiddenMessages();
        if (looks.here()) return void looks.all([...hiddenMessages].map(id => [id, HIDDEN]));
        for (const [id, { channelId }] of originals) if (hiddenMessages.has(id)) hideNow(channelId, id);
    },

    // Vencord's patch goes with the plugin, so hidden media shows again: here Phoenix gets it back.
    // `originals` stays: the message menu's copy of a message may have no media (see above), so it
    // is how Hide Media is still offered once the plugin is on again.
    stop() {
        for (const [id, { channelId, media }] of originals) if (hiddenMessages.has(id)) updateMessage(channelId, id, media);
        hiddenMessages.clear();
        hook();
    },

    shouldHide(messageId: string) {
        return hiddenMessages.has(messageId);
    },
});
