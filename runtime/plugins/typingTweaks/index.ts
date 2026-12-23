/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's TypingTweaks (Devs.zt, Devs.sadan).
 *
 * Phoenix draws "Name is typing..." itself, with each name as its own bold text run. Cinder's
 * userColor hook gives those runs the member's role colour (kind "typing", matched by the name
 * Phoenix shows among the users typing in the open channel). With more than three people typing,
 * Phoenix's "Several people are typing…" becomes Vencord's "A, B, and N others are typing..."
 * (native.cpp swaps the text; the names in it have no role colours). showAvatars puts each typing
 * user's avatar before their name, inside Phoenix's own text (typingDecorate, and the text for more
 * than three people; drawn by Cinder's inline images).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { GuildMemberStore, RelationshipStore, SelectedChannelStore, ChannelStore, TypingStore, UserStore } from "@webpack/common";

const N = (globalThis as any).__native;

const settings = definePluginSettings({
    showAvatars: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show avatars in the typing indicator"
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

// FIGURE SPACE, slot, 12 tag and 4 generation selectors (each followed by ZWNJ), EM SPACE.
const AVATAR_MARKER = /^\u2007(?:[\u{E0100}-\u{E01EF}]\u200c){17}\u2003/u;

function typingColor(name: string, id?: string) {
    name = name.replace(AVATAR_MARKER, "");
    const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    const guildId = channel?.guild_id;
    if (!channel || !guildId) return undefined;
    for (const userId of Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})) {
        if (id ? userId !== id : displayName(userId, guildId) !== name) continue;
        const member = GuildMemberStore.getMember(guildId, userId);
        return member?.colorString || member?.colorStrings?.primaryColor || undefined;
    }
}

// Their avatar as a mark in the text; "" while showAvatars is off or it can't be drawn.
function avatarMark(userId: string, guildId: string | undefined): string {
    if (!settings.store.showAvatars) return "";
    const url = UserStore.getUser(userId)?.getAvatarURL?.(guildId, 32);
    return url ? N?.imageMarker?.(url, 32, 32, 16, true) ?? "" : "";
}

export default definePlugin({
    name: "TypingTweaks",
    description: "Show avatars and role colours in the typing indicator",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.zt, Devs.sadan],
    settings,

    // Vencord's buildSeveralUsers, as text: two names, then how many more. Vencord names all but two
    // people and still says "and {all but two} others", which counts five people as six.
    typingSeveralText() {
        if (!settings.store.alternativeFormatting) return "";
        const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
        if (!channel) return "";
        const me = UserStore.getCurrentUser()?.id;
        const ids = Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})
            .filter(id => id !== me && !RelationshipStore.isBlockedOrIgnored(id));
        if (ids.length <= 3) return "";
        return ids.slice(0, 2).map(id => avatarMark(id, channel.guild_id) + displayName(id, channel.guild_id) + ", ").join("") + `and ${ids.length - 2} others are typing...`;
    },

    // A string Phoenix makes while it builds its typing bar: a typing user's name gets their avatar
    // before it; anything else is left ("").
    typingDecorate(text: string) {
        if (!settings.store.showAvatars) return "";
        const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
        if (!channel) return "";
        const me = UserStore.getCurrentUser()?.id;
        for (const id of Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})) {
            if (id === me || RelationshipStore.isBlockedOrIgnored(id) || displayName(id, channel.guild_id) !== text) continue;
            const m = avatarMark(id, channel.guild_id);
            return m ? m + text : "";
        }
        return "";
    },

    // userId: only on phones. Phoenix's text has just the name.
    userColor(kind: string, { userId, name }: { userId?: string; name?: string; }) {
        if (kind === "typing" && settings.store.showRoleColors && name) return typingColor(name, userId);
    },
    roleHeaderNames: () => [],   // it colours no member list headers
});
