/*
 * Cinder port of Vencord's RoleColorEverywhere (Devs.KingFish, Devs.lewisakura, Devs.AutumnVN,
 * Devs.Kyuuhachi, Devs.jamesbt365).
 *
 * Same settings. On Phoenix so far: names in the voice channel user list take the member's top
 * role colour (Cinder's userColor hook; speaking keeps Phoenix's highlight). Phoenix already
 * colours message authors, the reply bar and member list names itself. The other places are
 * marked "(not on Cinder yet)". Gradient role colours show their primary colour.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, GuildStore } from "@webpack/common";

const settings = definePluginSettings({
    chatMentions: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in chat mentions (including in the message box) (not on Cinder yet)",
        restartNeeded: true
    },
    memberList: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in member list role headers (not on Cinder yet)",
        restartNeeded: true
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
    userColor(kind: string, { guildId, userId }: { guildId: string, userId: string; }) {
        if (kind === "voice" && settings.store.voiceUsers) return this.getColorInt(userId, guildId) || undefined;
    },
});
