/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's RoleColorEverywhere (Devs.KingFish, Devs.lewisakura, Devs.AutumnVN,
 * Devs.Kyuuhachi, Devs.jamesbt365).
 *
 * Same settings. On Phoenix so far: names in the voice channel user list and user mentions in chat
 * and the message box take the member's top role colour, member list role headers their role's (Cinder's userColor hook; speaking keeps
 * Phoenix's highlight; the mention background stays Phoenix's). Phoenix already
 * colours message authors, the reply bar and member list names itself. The other places are
 * marked "(not on Cinder yet)". Gradient role colours show their primary colour.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { requestRedraw } from "@utils/misc";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, GuildStore, SelectedGuildStore, UserStore } from "@webpack/common";

// Cinder: Phoenix paints a mention as the text "@Name", so mentions are matched by the name it
// shows (server nickname, else display name, else username) among the open server's members.
// Painting only looks a name up: it has a few ms, and a big server has tens of thousands of members.
// The list is made outside of it, a slice at a time, and the one before stays until it is complete.
const SLICE_MS = 2, PAUSE_MS = 10, FRESH_MS = 5000;
let mentionGuild: string | undefined, mentionNames = new Map<string, string>();
let listing: string | undefined, nextList = 0, timer: ReturnType<typeof setTimeout> | undefined;

function listMentions(guildId: string) {
    const names = new Map<string, string>();
    let ids: string[] | undefined, at = 0, spent = 0;   // ids: not before the first slice, there can be 50,000
    listing = guildId;
    const slice = () => {
        const start = Date.now();
        ids ??= GuildMemberStore.getMemberIds(guildId) as string[];
        while (at < ids.length && Date.now() - start < SLICE_MS)
            for (const end = Math.min(at + 50, ids.length); at < end; at++) {
                const member = GuildMemberStore.getMember(guildId, ids[at]);
                const color = member?.colorString || member?.colorStrings?.primaryColor;
                if (!color) continue;
                const user = UserStore.getUser(ids[at]);
                const shown = member.nick || user?.globalName || user?.username;
                if (shown && !names.has(shown)) names.set(shown, color);
            }
        spent += Date.now() - start;
        if (at < ids.length) {
            timer = setTimeout(slice, PAUSE_MS);
            return;
        }
        const first = mentionGuild !== guildId;
        mentionGuild = guildId; mentionNames = names;
        listing = timer = undefined;
        nextList = Date.now() + Math.max(FRESH_MS, spent * 50);   // 2% of the time at most
        // Names painted before this was ready are remembered without a colour for 3 s (role_colors.cpp).
        if (first && names.size) timer = setTimeout(() => { timer = undefined; requestRedraw(); }, 3100);
    };
    timer = setTimeout(slice, 0);
}
function forgetMentions() {
    clearTimeout(timer);
    listing = timer = mentionGuild = undefined;
    mentionNames = new Map(); nextList = 0;
}
function mentionColor(name: string) {
    const guildId = SelectedGuildStore.getGuildId();
    if (!guildId) return undefined;
    // The list of a server that isn't open anymore: not finished, it would take the place of this one's.
    if (listing && listing !== guildId) {
        clearTimeout(timer);
        listing = timer = undefined;
    }
    if (listing !== guildId && (guildId !== mentionGuild || Date.now() >= nextList)) {
        clearTimeout(timer);
        listMentions(guildId);
    }
    return guildId === mentionGuild ? mentionNames.get(name) : undefined;
}

// Member list group headers ("Name — N"): a hoisted role of the open server with that name.
function roleHeaderColor(name: string) {
    const guildId = SelectedGuildStore.getGuildId();
    if (!guildId) return undefined;
    const roles = GuildStore.getRoles?.(guildId) ?? GuildStore.getGuild(guildId)?.roles ?? {};
    for (const role of Object.values<any>(roles))
        if (role.hoist && role.name === name && role.color) return role.color;
}

const settings = definePluginSettings({
    chatMentions: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in chat mentions (including in the message box)",
    },
    memberList: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in member list role headers",
    },
    voiceUsers: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in the voice chat user list",
    },
    reactorsList: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in the reactors list (not on Cinder yet)",
        restartNeeded: true
    },
    pollResults: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in the poll results (not on Cinder yet)",
        restartNeeded: true
    },
    colorChatMessages: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Color chat messages based on the author's role color (not on Cinder yet)",
        restartNeeded: true
    },
    messageSaturation: {
        type: OptionType.SLIDER,
        description: "Intensity of message coloring. (not on Cinder yet)",
        markers: makeRange(0, 100, 10),
        default: 30
    },
});

export default definePlugin({
    name: "RoleColorEverywhere",
    authors: [Devs.KingFish, Devs.lewisakura, Devs.AutumnVN, Devs.Kyuuhachi, Devs.jamesbt365],
    description: "Adds the top role color anywhere possible",
    settings,
    stop: forgetMentions,

    getMember(userId: string, channelOrGuildId: string) {
        const guildId = ChannelStore.getChannel(channelOrGuildId)?.guild_id ?? GuildStore.getGuild(channelOrGuildId)?.id;
        if (guildId == null) return null;
        const member = GuildMemberStore.getMember(guildId, userId);
        return member ? { guildId, member } : null;
    },

    getColorInt(userId: string, channelOrGuildId: string) {
        const colorString = this.getMember(userId, channelOrGuildId)?.member.colorString;
        return colorString && parseInt(colorString.slice(1), 16);
    },

    // Cinder: names Phoenix draws in its theme colour.
    userColor(kind: string, { guildId, userId, name }: { guildId: string, userId: string, name?: string; }) {
        if (kind === "voice" && settings.store.voiceUsers) return this.getColorInt(userId, guildId) || undefined;
        if (kind === "mention" && settings.store.chatMentions && name) return mentionColor(name);
        if (kind === "roleHeader" && settings.store.memberList && name) return roleHeaderColor(name);
    },
});
