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
 * Phoenix's highlight; the mention background stays Phoenix's). A mention of a role stays as it is,
 * as in Vencord, which only changes mentions of people. Phoenix already
 * colours message authors, the reply bar and member list names itself. The other places are
 * marked "(not on Cinder yet)". Gradient role colours show their primary colour.
 */

import { isPluginEnabled, plugins } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { requestRedraw } from "@utils/misc";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, GuildStore, SelectedGuildStore, UserStore } from "@webpack/common";

// Cinder: Phoenix paints a mention as the text "@Name", so mentions are matched by the name it
// shows (server nickname, else display name, else username) among the open server's members, and a
// member list group header ("Name — N") by the name of a hoisted role.
// A color picked for somebody in EditUsers is used as on Vencord.
// Painting only looks a name up: it has a few ms, and a big server has tens of thousands of members.
// The lists are made outside of it, a slice at a time, and the ones before stay until they are complete.
// (slices by number: Date.now moves in steps of up to 16 ms on Windows)
const editedColors = (): ((userId: string, hasRoleColor: boolean) => string | undefined) | undefined =>
    isPluginEnabled("EditUsers") ? plugins.EditUsers?.getNameColor : undefined;
const SLICE = 200, PAUSE_MS = 10, FRESH_MS = 5000, RETRY_MS = 5000, MAX_RETRY_MS = 5 * 60_000;
type Names = { guildId: string, colors: Map<string, string | number>; };
let mentions: Names | undefined, headers: Names | undefined;
let listing: string | undefined, nextList = 0, timer: ReturnType<typeof setTimeout> | undefined;
// When a slice that failed counts as lost: one that throws, or that Cinder cuts off, sets no next one. Then the list is begun again.
let lostAt = 0, retryMs = RETRY_MS;
function next(slice: () => void, ms: number) {
    lostAt = Date.now() + ms + retryMs;
    timer = setTimeout(slice, ms);
}

function listHeaders(guildId: string) {
    const colors: Names["colors"] = new Map();
    const roles = GuildStore.getRoles?.(guildId) ?? GuildStore.getGuild(guildId)?.roles ?? {};
    for (const role of Object.values<any>(roles))
        if (role.hoist && role.color && !colors.has(role.name)) colors.set(role.name, role.color);
    const first = headers?.guildId !== guildId;
    headers = { guildId, colors };
    if (first && colors.size) requestRedraw();
}
function listNames(guildId: string) {
    const colors: Names["colors"] = new Map();
    let ids: string[] | undefined, at = 0;   // ids: not before the second slice, there can be 50,000
    listing = guildId;
    const slice = () => {
        if (!ids) {
            listHeaders(guildId);
            ids = GuildMemberStore.getMemberIds(guildId) as string[];
        } else {
            const edited = editedColors();
            for (const end = Math.min(at + SLICE, ids.length); at < end; at++) {
                const member = GuildMemberStore.getMember(guildId, ids[at]);
                const roleColor = member?.colorString || member?.colorStrings?.primaryColor;
                const color = edited?.(ids[at], !!roleColor) ?? roleColor;
                if (!member || !color) continue;
                const user = UserStore.getUser(ids[at]);
                const shown = member.nick || user?.globalName || user?.username;
                if (shown && !colors.has(shown)) colors.set(shown, color);
            }
        }
        if (at < ids.length) {
            next(slice, PAUSE_MS);
            return;
        }
        const first = mentions?.guildId !== guildId;
        mentions = { guildId, colors };
        listing = timer = undefined;
        retryMs = RETRY_MS;
        nextList = Date.now() + Math.max(FRESH_MS, ids.length / 2);   // a member takes about 10 µs: 2% of the time
        if (first && colors.size) requestRedraw();
    };
    next(slice, 0);
}
function forgetNames() {
    clearTimeout(timer);
    listing = timer = mentions = headers = undefined;
    nextList = 0;
    retryMs = RETRY_MS;
}
// The colour from one of the lists; null while there is none for the open server.
function colorOf(which: "mention" | "roleHeader", name: string) {
    const guildId = SelectedGuildStore.getGuildId();
    if (!guildId) return undefined;
    // The lists of a server that isn't open anymore: not finished, they would take the place of this one's.
    if (listing && listing !== guildId) {
        clearTimeout(timer);
        listing = timer = undefined;
        retryMs = RETRY_MS;
    } else if (listing && Date.now() >= lostAt) {
        clearTimeout(timer);
        listing = timer = undefined;
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);   // (each failure is a line in the log)
    }
    if (listing !== guildId && (guildId !== mentions?.guildId || guildId !== headers?.guildId || Date.now() >= nextList)) listNames(guildId);
    const names = which === "mention" ? mentions : headers;
    return names?.guildId === guildId ? names.colors.get(name) : null;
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
    uses: ["color.voice"],
    privacy: [],
    security: [],
    description: "Adds the top role color anywhere possible",
    settings,
    stop: forgetNames,

    getMember(userId: string, channelOrGuildId: string) {
        const guildId = ChannelStore.getChannel(channelOrGuildId)?.guild_id ?? GuildStore.getGuild(channelOrGuildId)?.id;
        if (guildId == null) return null;
        const member = GuildMemberStore.getMember(guildId, userId);
        if (!member) return null;
        const color = editedColors()?.(userId, !!(member.colorString || member.colorStrings?.primaryColor));
        return { guildId, member: color ? { ...member, colorString: color, colorStrings: null } : member };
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
        if (kind === "mention" && settings.store.chatMentions && name) return colorOf(kind, name);
        if (kind === "roleHeader" && settings.store.memberList && name) return colorOf(kind, name);
    },
    // The only headers it colours, so Cinder asks about no other text.
    roleHeaderNames() {
        const guildId = SelectedGuildStore.getGuildId();
        return settings.store.memberList && guildId ? guildRoles(guildId).filter(r => r.hoist && r.color).map(r => r.name) : [];
    },
});
