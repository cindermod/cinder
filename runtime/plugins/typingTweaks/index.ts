/*
 * Cinder port of Vencord's TypingTweaks (Devs.zt, Devs.sadan).
 *
 * Phoenix draws "Name is typing..." itself, with each name as its own bold text run. Cinder's
 * userColor hook gives those runs the member's role colour (kind "typing", matched by the name
 * Phoenix shows among the users typing in the open channel). With more than three people typing,
 * Phoenix's "Several people are typing…" becomes Vencord's "A, B, and N others are typing..."
 * (native.cpp swaps the text; the names in it are plain). Avatars in the indicator are not on
 * Cinder yet.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { GuildMemberStore, RelationshipStore, SelectedChannelStore, ChannelStore, TypingStore, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    showAvatars: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show avatars in the typing indicator (not on Cinder yet)"
    },
    showRoleColors: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show role colors in the typing indicator"
    },
    alternativeFormatting: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show a more useful message when several users are typing"
    }
});

// Vencord's getDisplayName: the server nickname (or friend nickname in DMs), else the user's name.
function displayName(userId: string, guildId: string | undefined) {
    const user = UserStore.getUser(userId);
    const nick = guildId ? GuildMemberStore.getNick(guildId, userId) : RelationshipStore.getNickname?.(userId);
    return nick || user?.globalName || user?.username;
}

function typingColor(name: string) {
    const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    const guildId = channel?.guild_id;
    if (!channel || !guildId) return undefined;
    for (const userId of Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})) {
        if (displayName(userId, guildId) !== name) continue;
        const member = GuildMemberStore.getMember(guildId, userId);
        return member?.colorString || member?.colorStrings?.primaryColor || undefined;
    }
}

export default definePlugin({
    name: "TypingTweaks",
    description: "Show avatars and role colours in the typing indicator",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.zt, Devs.sadan],
    settings,

    // Vencord's buildSeveralUsers, as text: the first (count) names, then "and {count} others",
    // count being the number of users typing minus two (as Vencord has it).
    typingSeveralText() {
        if (!settings.store.alternativeFormatting) return "";
        const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
        if (!channel) return "";
        const me = UserStore.getCurrentUser()?.id;
        const ids = Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})
            .filter(id => id !== me && !RelationshipStore.isBlocked(id));
        if (ids.length <= 3) return "";
        const count = ids.length - 2;
        return ids.slice(0, count).map(id => displayName(id, channel.guild_id) + ", ").join("") + `and ${count} others are typing...`;
    },

    userColor(kind: string, { name }: { name?: string; }) {
        if (kind === "typing" && settings.store.showRoleColors && name) return typingColor(name);
    },
});
