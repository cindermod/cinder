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
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, GuildStore, SelectedGuildStore, UserStore } from "@webpack/common";

// Cinder: Phoenix paints a mention as the text "@Name", so mentions are matched by the name it
// shows (server nickname, else display name, else username) among the open server's members.
// Building the list reads every known member, so it is kept a while.
const MENTION_TTL = 30000;
let mentionGuild: string | undefined, mentionAt = 0, mentionNames = new Map<string, string>();
function mentionColor(name: string) {
    const guildId = SelectedGuildStore.getGuildId();
    if (!guildId) return undefined;
    if (guildId !== mentionGuild || Date.now() - mentionAt > MENTION_TTL) {
        mentionGuild = guildId; mentionAt = Date.now(); mentionNames = new Map();
        for (const userId of GuildMemberStore.getMemberIds(guildId)) {
            const member = GuildMemberStore.getMember(guildId, userId);
            const color = member?.colorString || member?.colorStrings?.primaryColor;
            if (!color) continue;
            const user = UserStore.getUser(userId);
            const shown = member.nick || user?.globalName || user?.username;
            if (shown && !mentionNames.has(shown)) mentionNames.set(shown, color);
        }
    }
    return mentionNames.get(name);
}

// Member list group headers ("Name — N"): a hoisted role of the open server with that name.
function roleHeaderColor(name: string) {
    const guildId = SelectedGuildStore.getGuildId();
    if (!guildId) return undefined;
    for (const role of guildRoles(guildId))
        if (role.hoist && role.name === name && role.color) return role.color;
}
const guildRoles = (guildId: string) =>
    Object.values<any>(GuildStore.getRoles?.(guildId) ?? GuildStore.getGuild(guildId)?.roles ?? {});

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
        description: "Show role colors in the reactors list",
        unavailable: "Not on Cinder yet: names in that window keep Discord's color.",
        restartNeeded: true
    },
    pollResults: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in the poll results",
        unavailable: "Not on Cinder yet: names in that window keep Discord's color.",
        restartNeeded: true
    },
    colorChatMessages: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Color chat messages based on the author's role color",
        unavailable: "Not on Cinder yet: messages keep their color.",
        restartNeeded: true
    },
    messageSaturation: {
        type: OptionType.SLIDER,
        description: "Intensity of message coloring.",
        unavailable: "Not on Cinder yet: messages keep their color.",
        markers: makeRange(0, 100, 10),
        default: 30
    },
});

export default definePlugin({
    name: "RoleColorEverywhere",
    authors: [Devs.KingFish, Devs.lewisakura, Devs.AutumnVN, Devs.Kyuuhachi, Devs.jamesbt365],
    description: "Adds the top role color anywhere possible",
    settings,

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
        // A phone says who is meant. Phoenix only knows the name, which several members can have.
        if (kind === "mention" && settings.store.chatMentions && userId) return this.getColorInt(userId, guildId) || undefined;
        if (kind === "mention" && settings.store.chatMentions && name) return mentionColor(name);
        if (kind === "roleHeader" && settings.store.memberList && name) return roleHeaderColor(name);
    },
    // The only headers it colours, so Cinder asks about no other text.
    roleHeaderNames() {
        const guildId = SelectedGuildStore.getGuildId();
        return settings.store.memberList && guildId ? guildRoles(guildId).filter(r => r.hoist && r.color).map(r => r.name) : [];
    },
});
