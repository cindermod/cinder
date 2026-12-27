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
 * (native.cpp swaps the text; on Windows and Linux its names take their role colours too). showAvatars puts each typing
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

// The last colour of each name in the bar. Phoenix can show a name some seconds longer than TypingStore has it.
const lastColors = new Map<string, string | undefined>();
function typingColor(name: string, id?: string) {
    name = name.replace(AVATAR_MARKER, "");
    const channel = ChannelStore.getChannel(SelectedChannelStore.getShownChannelIds()[0]);
    const guildId = channel?.guild_id;
    if (!channel || !guildId) return undefined;
    const colors = new Set(Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})
        .filter(userId => id ? userId === id : displayName(userId, guildId) === name)
        .map(userId => memberColor(userId, guildId)));
    const key = `${channel.id} ${id ?? name}`;
    if (!colors.size) return lastColors.get(key);
    const color = colors.size === 1 ? [...colors][0] : undefined;   // two people of one name, two colours: none
    lastColors.delete(key);   // the newest last
    lastColors.set(key, color);
    if (lastColors.size > 50) lastColors.delete(lastColors.keys().next().value!);
    return color;
}

function memberColor(userId: string, guildId: string): string | undefined {
    const member = GuildMemberStore.getMember(guildId, userId);
    return member?.colorString || member?.colorStrings?.primaryColor || undefined;
}

// The last texts for several people, and the two people named in each: a name can hold a comma, "and" or
// somebody else's name, so who is who can't be read from the text. null: the same text for other people too.
type Named = { id: string; name: string; }[];
const several = new Map<string, { guildId: string | undefined; named: Named; } | null>();
function remember(text: string, guildId: string | undefined, named: Named) {
    const before = several.get(text);
    const same = before === undefined || before && before.guildId === guildId
        && before.named.every((n, i) => n.id === named[i].id && n.name === named[i].name);
    several.delete(text);   // the newest last
    several.set(text, same ? { guildId, named } : null);
    if (several.size > 20) several.delete(several.keys().next().value!);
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
    uses: ["image.paint"],
    privacy: [],
    security: [],
    settings,

    // Vencord's buildSeveralUsers, as text: two names, then how many more. Vencord names all but two
    // people and still says "and {all but two} others", which counts five people as six.
    typingSeveralText() {
        if (!settings.store.alternativeFormatting) return "";
        const channel = ChannelStore.getChannel(SelectedChannelStore.getShownChannelIds()[0]);
        if (!channel) return "";
        const me = UserStore.getCurrentUser()?.id;
        const ids = Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})
            .filter(id => id !== me && !RelationshipStore.isBlockedOrIgnored(id));
        if (ids.length <= 3) return "";
        const named = ids.slice(0, 2).map(id => ({ id, name: avatarMark(id, channel.guild_id) + displayName(id, channel.guild_id) }));
        const text = named.map(n => n.name + ", ").join("") + `and ${ids.length - 2} others are typing...`;
        remember(text, channel.guild_id, named);
        return text;
    },

    // The two names in such a text, in its order, with their role colours.
    typingSeveralNames(text: string) {
        const known = settings.store.showRoleColors && several.get(text);
        if (!known || !known.guildId) return undefined;
        return known.named.map(n => ({ name: n.name, color: memberColor(n.id, known.guildId!) }));
    },

    // A string Phoenix makes while it builds its typing bar: a typing user's name gets their avatar
    // before it; anything else is left ("").
    typingDecorate(text: string) {
        if (!settings.store.showAvatars) return "";
        const channel = ChannelStore.getChannel(SelectedChannelStore.getShownChannelIds()[0]);
        if (!channel) return "";
        const me = UserStore.getCurrentUser()?.id;
        for (const id of Object.keys(TypingStore.getTypingUsers(channel.id) ?? {})) {
            if (id === me || RelationshipStore.isBlockedOrIgnored(id) || displayName(id, channel.guild_id) !== text) continue;
            const m = avatarMark(id, channel.guild_id);
            return m ? m + text : "";
        }
        return "";
    },

    stop() { several.clear(); lastColors.clear(); },

    // userId: only on phones. Phoenix's text has just the name.
    userColor(kind: string, { userId, name }: { userId?: string; name?: string; }) {
        if (kind === "typing" && settings.store.showRoleColors && name) return typingColor(name, userId);
    },
    roleHeaderNames: () => [],   // it colours no member list headers
});
