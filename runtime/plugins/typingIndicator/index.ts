/*
 * Cinder port of Vencord's TypingIndicator (Devs.Nuckyz, Devs.fawn, Devs.Sqaaakoi).
 * Phoenix draws the channel list itself, so instead of animated dots and avatars next to the
 * channel, the channel's name in the list gets who is typing ("general • Alice is typing...")
 * through Cinder's channelListName hook. Same settings and rules as Vencord: yourself is never
 * shown; muted channels, the open channel, blocked and ignored users are optional.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { requestRedraw } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, RelationshipStore, SelectedChannelStore, TypingStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

const enum IndicatorMode {
    Dots = 1 << 0,
    Avatars = 1 << 1
}

const settings = definePluginSettings({
    includeCurrentChannel: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for the currently selected channel",
        default: true
    },
    includeMutedChannels: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for muted channels.",
        default: false
    },
    includeIgnoredUsers: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for ignored users.",
        default: false
    },
    includeBlockedUsers: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for blocked users.",
        default: false
    },
    indicatorMode: {
        type: OptionType.SELECT,
        description: "How should the indicator be displayed?",
        options: [
            { label: "Names and dots", value: IndicatorMode.Dots | IndicatorMode.Avatars, default: true },
            { label: "Dots", value: IndicatorMode.Dots },
            { label: "Names", value: IndicatorMode.Avatars },
        ],
    }
});

function getDisplayName(guildId: string | undefined, userId: string) {
    const user = UserStore.getUser(userId);
    return (guildId && GuildMemberStore.getNick(guildId, userId)) || user?.global_name || user?.username || "Someone";
}

// Vencord's tooltip text (ONE/TWO/THREE/SEVERAL_USERS_TYPING).
function typingText(guildId: string | undefined, ids: string[]) {
    const [a, b, c] = ids.map(id => getDisplayName(guildId, id));
    switch (ids.length) {
        case 1: return `${a} is typing...`;
        case 2: return `${a} and ${b} are typing...`;
        case 3: return `${a}, ${b} and ${c} are typing...`;
        default: return "Several people are typing...";
    }
}

function onTypingChange() { requestRedraw(); }

export default definePlugin({
    name: "TypingIndicator",
    description: "Adds an indicator if someone is typing on a channel.",
    tags: ["Notifications", "Appearance", "Servers"],
    authors: [Devs.Nuckyz, Devs.fawn, Devs.Sqaaakoi],
    settings,

    start() { TypingStore.addChangeListener(onTypingChange); },
    stop() { TypingStore.removeChangeListener(onTypingChange); requestRedraw(); },

    channelListName(channel: any, name: string) {
        const channelId = channel.id;
        const guildId = channel.guild_id ?? ChannelStore.getChannel(channelId)?.guild_id;
        if (!settings.store.includeMutedChannels && UserGuildSettingsStore.isChannelMuted(guildId, channelId)) return;
        if (!settings.store.includeCurrentChannel && SelectedChannelStore.getChannelId() === channelId) return;

        const myId = UserStore.getCurrentUser()?.id;
        const ids = Object.keys(TypingStore.getTypingUsers(channelId)).filter(id =>
            id !== myId
            && !(RelationshipStore.isBlocked(id) && !settings.store.includeBlockedUsers)
            && !(RelationshipStore.isIgnored(id) && !settings.store.includeIgnoredUsers)
        );
        if (!ids.length) return;

        const mode = settings.store.indicatorMode;
        // Dots first: a long row is cut at the end, and the dots are the indicator.
        const parts: string[] = [];
        if (mode & IndicatorMode.Dots) parts.push("•••");
        if (mode & IndicatorMode.Avatars) parts.push(typingText(guildId, ids));
        return `${name}  ${parts.join(" ")}`;
    },
});
