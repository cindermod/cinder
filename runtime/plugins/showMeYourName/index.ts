/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 rini
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ShowMeYourName (Devs.Rini, Devs.TheKodeToad, Devs.rae).
 * Phoenix draws message headers itself; the plugin gives it the name to show through Cinder's
 * messageAuthorName hook, and the one above a reply through messageReplyName ("In Replies"). The
 * suffix is not styled separately (Vencord shows it dimmer).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, RelationshipStore } from "@webpack/common";

const settings = definePluginSettings({
    mode: {
        type: OptionType.SELECT,
        description: "How to display usernames and nicks",
        options: [
            { label: "Username then nickname", value: "user-nick", default: true },
            { label: "Nickname then username", value: "nick-user" },
            { label: "Username only", value: "user" },
            { label: "Nickname only", value: "nick" },
        ],
    },
    friendNicknames: {
        type: OptionType.SELECT,
        description: "How to prioritise friend nicknames over server nicknames",
        options: [
            { label: "Show friend nicknames only in direct messages", value: "dms", default: true },
            { label: "Prefer friend nicknames over server nicknames", value: "always" },
            { label: "Prefer server nicknames over friend nicknames", value: "fallback" }
        ]
    },
    displayNames: {
        type: OptionType.BOOLEAN,
        description: "Use display names in place of usernames",
        default: false
    },
    inReplies: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Also apply functionality to reply previews",
    },
});

// `shown` is the name Phoenix resolved for the header (server nick, display name or username). It is the nick of now:
// messages loaded from history carry no member object, and in the others it is as old as the message.
function renderName(d: any, shown?: string): string | undefined {
    const author = d?.author;
    if (!author?.username || author.bot || d.webhook_id) return;
    // Do not expand an already masked header to a username or friend nickname.
    // Cinder gets the displayed name here, not a streamer mode setting.
    if (shown && /^.?(?:\*{3,}|•{3,}|…|\.{3})$/u.test(shown)) return;
    const { mode, friendNicknames, displayNames } = settings.store;
    let username = author.username;
    if (displayNames) username = author.global_name || username;

    const serverNick = !shown ? d.member?.nick : shown !== author.global_name && shown !== author.username ? shown : undefined;
    let nick = serverNick || author.global_name || author.username;
    const friendNickname = RelationshipStore.getNickname(author.id);
    if (friendNickname) {
        const isPrivate = !d.guild_id || ChannelStore.getChannel(d.channel_id)?.isPrivate?.();
        if (friendNicknames === "always" || (friendNicknames === "dms" && isPrivate) || (friendNicknames === "fallback" && !serverNick))
            nick = friendNickname;
    }

    if (username.toLowerCase() === nick.toLowerCase() && mode !== "user") return nick;
    if (mode === "user-nick") return `${username} (${nick})`;
    if (mode === "nick-user") return `${nick} (${username})`;
    if (mode === "nick") return nick;
    return username;
}

export default definePlugin({
    name: "ShowMeYourName",
    description: "Display usernames next to nicks, or no nicks at all",
    authors: [Devs.Rini, Devs.TheKodeToad, Devs.rae],
    privacy: [],
    security: [],
    settings,

    messageAuthorName(message: any, name: string) {
        return renderName(message, name);
    },

    messageReplyName(answered: any, name: string) {
        if (!settings.store.inReplies) return;
        const at = name.startsWith("@") ? "@" : "";   // a reply that mentions
        const ours = renderName(answered, name.slice(at.length));
        return ours && at + ours;
    },
});
