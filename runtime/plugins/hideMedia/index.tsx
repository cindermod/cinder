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
 * so Show Media puts them back. Where the bar over a message takes no plugin buttons (@api/MessagePopover), the
 * button is a message menu item. Both are there when the message or a forwarded one has media. Hidden messages are kept
 * by id in the DataStore under Vencord's key.
 */

import { get, set } from "@api/DataStore";
import { addGatewayInterceptor } from "@api/Gateway";
import { messagePopoverWorks } from "@api/MessagePopover";
import { updateMessage } from "@api/MessageUpdater";
import { migratePluginSettings } from "@api/Settings";
import { PhoenixIcon } from "@components/PhoenixIcon";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";
import { MessageStore } from "cinder/stores";

const KEY = "HideAttachments_HiddenIds";
const MEDIA = ["attachments", "embeds", "sticker_items", "components"] as const;

let hiddenMessages = new Set<string>();
// id -> the media fields as Discord sent them (the message and each forwarded snapshot), and
// the message's channel. Kept after Show Media too: the message menu gets the message from Cinder's
// native message cache, which after a restart only has the copy without media from the history
// fetch (a MESSAGE_UPDATE Cinder hands Phoenix doesn't reach it), so this is how it knows there is
// media to hide again.
const originals = new Map<string, { channelId: string; media: any; restored?: boolean; }>();

// Clicks in one run share one set of ids. An old load must not reattach the hooks after stop.
let startup: Promise<void> | undefined;

// New and edited messages are only looked at while some message is hidden: every handler on
// MESSAGE_CREATE costs a parse of each message, so the plugin costs nothing until it is used.
let unhook: (() => void)[] = [];
function hook() {
    const want = hiddenMessages.size > 0;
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
    const fields = mediaOf(msg);
    if ("message_snapshots" in msg) fields.message_snapshots = msg.message_snapshots;
    if (!Object.keys(fields).length) return;
    const media = JSON.parse(JSON.stringify(fields));
    const old = originals.get(msg.id);
    originals.set(msg.id, { channelId: msg.channel_id ?? old?.channelId, media: { ...old?.media, ...media } });
}

// `msg` without media, when it is hidden (changed in place). True if it changed.
export function strip(msg: any) {
    if (!msg?.id || !hiddenMessages.has(msg.id)) return false;
    // On the wire an empty array removes the old field. An omitted one leaves it alone.
    const present = hasMedia(msg);
    if (present || originals.has(msg.id)) remember(msg);
    if (!present) return false;
    Object.assign(msg, emptied(msg));
    for (const s of msg.message_snapshots ?? []) if (s?.message) Object.assign(s.message, emptied(s.message));
    return true;
}

// Hands Phoenix a hidden message without its media (its media kept in `originals`).
function hideNow(channelId: string, messageId: string) {
    const raw = MessageStore.getRawMessage(channelId, messageId);
    if (!raw) return;
    const shown = { ...raw };
    // A cached copy may be empty because we stripped it ourselves.
    if (hasMedia(shown)) strip(shown);
    // After stop restored a stored message, a later empty copy is a real edit.
    else if (originals.get(messageId)?.restored) remember(shown);
    updateMessage(channelId, messageId, { ...emptied(raw), ...(shown.message_snapshots ? { message_snapshots: shown.message_snapshots } : {}) });
}

async function toggleHide(channelId: string, messageId: string) {
    const current = startup;
    if (!current) return;
    await current;
    if (startup !== current) return;
    const ids = hiddenMessages;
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

const stripAll = (messages: any[]) => {
    let any = false;
    for (const m of messages) any = strip(m) || any;
    return any;
};
// Search answers with groups of messages. (threads: only their names)
const searchResponse = (body: any) => Array.isArray(body?.messages) && stripAll(body.messages.flat()) ? body : undefined;

// Whether the message has media to hide, or hidden media to show.
function canToggle(message: any) {
    if (hiddenMessages.has(message.id) || hasMedia(message)) return true;
    // A stripped menu copy can be older than Show Media. Trust a later edit
    // in the store over our saved copy if it has since cleared the media.
    const kept = originals.get(message.id);
    return !!kept && hasMedia(MessageStore.getMessage(kept.channelId, message.id) ?? kept.media);
}

const HideIcon = ({ width = 20 }: { width?: number; }) => <PhoenixIcon name="EyeSlash" size={width} />;
const ShowIcon = ({ width = 20 }: { width?: number; }) => <PhoenixIcon name="Eye" size={width} />;

export default definePlugin({
    name: "HideMedia",
    description: "Hide attachments and embeds for individual messages via the hover button",
    tags: ["Chat", "Appearance"],
    authors: [Devs.Ven, Devs.c0nnorgg],
    privacy: [
        { text: "Keeps a list of the messages whose media you hid on this computer." },
    ],
    security: [],
    requires: ["gateway.rewrite", "http.response"],

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || messagePopoverWorks() || !canToggle(message)) return;
            const isHidden = hiddenMessages.has(message.id);
            children.push(
                <Menu.MenuItem
                    id="vc-hide-media"
                    label={isHidden ? "Show Media" : "Hide Media"}
                    icon={isHidden ? "Eye" : "EyeSlash"}
                    freshMessageAction
                    action={() => toggleHide(message.channel_id, message.id)}
                />
            );
        },
    },

    messagePopoverButton: {
        icon: HideIcon,
        render(message) {
            if (!canToggle(message)) return null;
            const isHidden = hiddenMessages.has(message.id);
            return {
                label: isHidden ? "Show Media" : "Hide Media",
                icon: isHidden ? ShowIcon : HideIcon,
                onClick: () => toggleHide(message.channel_id, message.id),
            };
        },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any) {
            return Array.isArray(body) && stripAll(body) ? body : undefined;
        },
        // Pinned messages and search results have copies of their own.
        "GET /channels/:id/messages/pins"(body: any) {
            return Array.isArray(body?.items) && stripAll(body.items.map((i: any) => i?.message)) ? body : undefined;
        },
        "GET /channels/:id/pins"(body: any) {
            return Array.isArray(body) && stripAll(body) ? body : undefined;
        },
        "GET /channels/:id/messages/search": searchResponse,
        "GET /guilds/:id/messages/search": searchResponse,
    },

    renderMessageAccessory({ message }: any) {
        if (!message?.id || !hiddenMessages.has(message.id) || !hasMedia(originals.get(message.id)?.media)) return null;
        return (
            <span style={{ color: "var(--text-muted)", fontStyle: "italic", fontWeight: 400, marginTop: message.content ? 8 : 0 }}>
                Media Hidden
            </span>
        );
    },

    // Turned back on: the hidden messages it handed back on stop are hidden again, as Vencord's
    // patch hides them again.
    start() {
        const current: Promise<void> = get<Set<string>>(KEY).then(ids => {
            if (startup !== current) return;
            hiddenMessages = ids ?? new Set();
            hook();
            for (const [id, { channelId }] of originals) if (hiddenMessages.has(id)) hideNow(channelId, id);
        });
        startup = current;
        return current;
    },

    // Vencord's patch goes with the plugin, so hidden media shows again: here Phoenix gets it back.
    // `originals` stays: the message menu's copy of a message may have no media (see above), so it
    // is how Hide Media is still offered once the plugin is on again.
    stop() {
        startup = undefined;
        for (const [id, kept] of originals) {
            if (!hiddenMessages.has(id) || !MessageStore.getMessage(kept.channelId, id)) continue;
            updateMessage(kept.channelId, id, kept.media);
            kept.restored = true;
        }
        hiddenMessages.clear();
        hook();
    },

    shouldHide(messageId: string) {
        return hiddenMessages.has(messageId);
    },
});
