/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's BlurNSFW (Devs.Ven). Vencord blurs the images of messages in NSFW
 * channels with CSS until hovered. Phoenix has no CSS, but it blurs spoiler attachments: so in NSFW
 * channels each attachment is handed to Phoenix marked as a spoiler (the IS_SPOILER flag; not the
 * SPOILER_ name prefix, which shows in file names and in other plugins), in new and edited messages
 * (and forwarded ones), history,
 * pins and search results. Differences: a click reveals an image instead of hovering over it, embeds
 * (link previews) are not blurred, Phoenix's own blur is used (Blur Amount 0 turns it off, any other
 * value blurs the same), and "Show spoiler content: always" in Discord's settings shows them.
 * A thread counts as NSFW when its channel is. On phones the messages stay as Discord sent them, and are only drawn
 * with a spoiler (@api/MessageLooks). Pins and search results are marked as here.
 */

import { addGatewayInterceptor } from "@api/Gateway";
import { messageLooks } from "@api/MessageLooks";
import { updateMessage } from "@api/MessageUpdater";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildStore, MessageStore } from "cinder/stores";

const IS_SPOILER = 1 << 3;   // MessageAttachmentFlags

const looks = messageLooks("BlurNSFW");

const settings = definePluginSettings({
    blurAmount: {
        type: OptionType.NUMBER,
        description: "Blur Amount (in pixels; on Cinder Phoenix's spoiler blur is used, 0 turns it off)",
        default: 10,
        min: 0,
        onChange: () => resync(),
    },
    ignoredChannels: {
        type: OptionType.STRING,
        description: "List of channel IDs to not blur attachments in, separated by a space or comma",
        default: "",
        multiline: true,
        onChange: () => resync(),
    }
});

// As Vencord's shouldBlur, with a thread inheriting its channel's NSFW mark.
function shouldBlur(channelId?: string) {
    if (!channelId || !(settings.store.blurAmount > 0)) return false;
    const channel = ChannelStore.getChannel(channelId);
    const parent = channel?.parent_id ? ChannelStore.getChannel(channel.parent_id) : undefined;
    if (!channel?.nsfw && !(channel?.isThread?.() && parent?.nsfw)) return false;
    const { ignoredChannels } = settings.store;
    return !ignoredChannels.includes(channel.id) && !(channel.parent_id && ignoredChannels.includes(channel.parent_id));
}

// attachment id -> its flags as Discord sent them; message id -> channel id, for the
// messages that had one changed (to put them back when the plugin stops or a channel is ignored).
const originals = new Map<string, { flags?: number; }>();
const marked = new Map<string, string>();

// A file sent as a spoiler: Discord's SPOILER_ name, or the flag.
const isSpoiler = (a: any) => typeof a?.filename === "string" && a.filename.startsWith("SPOILER_") || ((a?.flags ?? 0) & IS_SPOILER) !== 0;
const attachmentLists = (msg: any): any[][] => [msg?.attachments, ...(msg?.message_snapshots ?? []).map((s: any) => s?.message?.attachments)].filter(Array.isArray);

// `msg`'s attachments as spoilers (changed in place), when its channel is blurred. True if it changed.
export function mark(msg: any, channelId = msg?.channel_id) {
    if (!msg?.id) return false;
    noteChannel(channelId);
    if (!shouldBlur(channelId)) return false;
    let changed = false;
    for (const list of attachmentLists(msg)) for (const a of list) {
        if (!a?.id || isSpoiler(a)) continue;
        originals.set(a.id, { flags: a.flags });
        a.flags = (a.flags ?? 0) | IS_SPOILER;
        changed = true;
    }
    if (changed) marked.set(msg.id, channelId);
    return changed;
}

// `msg`'s attachments as Discord sent them (changed in place). True if it changed.
function unmark(msg: any) {
    let changed = false;
    for (const list of attachmentLists(msg)) for (const a of list) {
        const o = a?.id && originals.get(a.id);
        if (!o) continue;
        if (o.flags === undefined) delete a.flags; else a.flags = o.flags;
        changed = true;
    }
    return changed;
}

const changedFields = (msg: any) => ({ attachments: msg.attachments, ...(msg.message_snapshots ? { message_snapshots: msg.message_snapshots } : {}) });

// NSFW channels (not threads) seen in READY and channel events. New and edited messages are only
// looked at while one of them is blurred: every handler on MESSAGE_CREATE costs a parse of each
// message, so without NSFW channels the plugin costs nothing.
const nsfwChannels = new Set<string>();
let started = false;
let unhook: (() => void)[] = [];
function hook() {
    const want = started && !looks.here() && [...nsfwChannels].some(id => shouldBlur(id));
    if (want === unhook.length > 0) return;
    if (!want) { unhook.forEach(f => f()); unhook = []; return; }
    const fn = (d: any) => mark(d) ? d : undefined;
    unhook = [addGatewayInterceptor("MESSAGE_CREATE", fn), addGatewayInterceptor("MESSAGE_UPDATE", fn)];
}

// Only a channel that says whether it is NSFW changes the set: an update without the field (seen
// live, a CHANNEL_UPDATE nobody made) says nothing about it.
function seeChannel(c: any) {
    if (!c?.id || typeof c.nsfw !== "boolean") return;
    if (c.nsfw) nsfwChannels.add(c.id); else nsfwChannels.delete(c.id);
}

// A message's channel as the stores have it (a thread: its channel): kept if NSFW, so the set
// mends itself when an event was missed.
function noteChannel(channelId?: string) {
    if (!channelId) return;
    const ch = ChannelStore.getChannel(channelId);
    const c = ch?.isThread?.() && ch.parent_id ? ChannelStore.getChannel(ch.parent_id) : ch;
    if (c?.nsfw && !nsfwChannels.has(c.id)) { nsfwChannels.add(c.id); hook(); }
}

// Every NSFW channel the stores have (once per guild; start and setting changes only).
function seedFromStores() {
    for (const gid of Object.keys(GuildStore.getGuilds() ?? {}))
        for (const c of Object.values(ChannelStore.getMutableGuildChannelsForGuild(gid) ?? {})) seeChannel(c);
}

// Loaded messages as they should be now: marked in blurred channels, as sent elsewhere (or
// everywhere once stopped). Vencord's CSS applies at once; here Phoenix gets a MESSAGE_UPDATE.
function resync() {
    if (looks.here()) {
        const { blurAmount, ignoredChannels } = settings.store;
        if (started) looks.channels(blurAmount > 0 ? { nsfw: true, blur: true, except: ignoredChannels.match(/\d+/g) ?? [] } : null);
        return;
    }
    if (started) seedFromStores();
    hook();
    for (const [id, channelId] of [...marked]) {
        if (started && shouldBlur(channelId)) continue;
        marked.delete(id);
        const raw = MessageStore.getRawMessage(channelId, id);
        if (raw && unmark(raw)) updateMessage(channelId, id, changedFields(raw));
    }
    if (!started) { originals.clear(); return; }
    // (Messages already loaded in threads are left: the stores have no list of a channel's threads.)
    for (const channelId of nsfwChannels) {
        if (!shouldBlur(channelId)) continue;
        for (const m of MessageStore.getMessages(channelId)?.toArray?.() ?? []) {
            if (marked.has(m.id)) continue;
            const raw = MessageStore.getRawMessage(channelId, m.id);
            if (raw && mark(raw, channelId)) updateMessage(channelId, m.id, changedFields(raw));
        }
    }
}

const markAll = (list: any) => {
    let any = false;
    for (const m of Array.isArray(list) ? list : []) any = mark(m) || any;
    return any;
};
// Search results: lists of messages (the hit and the messages around it).
const searchResponse = (body: any) => {
    let any = false;
    for (const group of body?.messages ?? []) any = markAll(group) || any;
    return any ? body : undefined;
};

export default definePlugin({
    name: "BlurNSFW",
    description: "Blur attachments in NSFW channels until hovered",
    tags: ["Privacy", "Appearance"],
    authors: [Devs.Ven],
    readsMessages: true,
    settings,
    requires: ["message.look"],
    protects: ["NSFW pictures"],   // on phones: blurred until this has said in which channels

    shouldBlur(channel?: { id: string; }) {
        return shouldBlur(channel?.id);
    },

    flux: {
        READY(e: any) {
            for (const g of e.guilds ?? []) for (const c of g.channels ?? []) seeChannel(c);
            hook();
        },
        GUILD_CREATE(e: any) {
            for (const c of e.channels ?? []) seeChannel(c);
            hook();
        },
        CHANNEL_CREATE(e: any) { seeChannel(e.channel ?? e); hook(); },
        CHANNEL_UPDATE(e: any) { seeChannel(e.channel ?? e); hook(); },
        CHANNEL_DELETE(e: any) { nsfwChannels.delete((e.channel ?? e)?.id); hook(); },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any) { return !looks.here() && markAll(body) ? body : undefined; },
        "GET /channels/:id/messages/pins"(body: any) {
            let any = false;
            for (const item of body?.items ?? []) any = mark(item?.message) || any;
            return any ? body : undefined;
        },
        "GET /channels/:id/pins"(body: any) { return markAll(body) ? body : undefined; },
        "GET /channels/:id/messages/search": searchResponse,
        "GET /guilds/:id/messages/search": searchResponse,
    },

    start() {
        started = true;
        resync();
    },

    // Vencord's style goes with the plugin: here Phoenix gets the attachments back as sent.
    stop() {
        started = false;
        resync();
    },
});
