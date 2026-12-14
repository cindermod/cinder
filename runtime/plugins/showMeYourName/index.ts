/*
 * Cinder port of Vencord's ShowMeYourName (Devs.Rini, Devs.TheKodeToad, Devs.rae).
 * Phoenix draws names itself, so the plugin rewrites the name it is given in incoming messages
 * (member nick in servers, display name in DMs) to "username (nick)" and the like. The suffix is
 * not styled, and the name changes wherever Phoenix shows it, not only in chat.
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
});

function renderName(d: any): string | undefined {
    const author = d?.author;
    if (!author?.username || author.bot || d.webhook_id) return;
    const { mode, friendNicknames, displayNames } = settings.store;
    let username = author.username;
    if (displayNames) username = author.global_name || username;

    let nick = d.member?.nick || author.global_name || author.username;
    const friendNickname = RelationshipStore.getNickname(author.id);
    if (friendNickname) {
        const isPrivate = !d.guild_id || ChannelStore.getChannel(d.channel_id)?.isPrivate?.();
        if (friendNicknames === "always" || (friendNicknames === "dms" && isPrivate) || (friendNicknames === "fallback" && !d.member?.nick))
            nick = friendNickname;
    }

    if (username.toLowerCase() === nick.toLowerCase() && mode !== "user") return nick;
    if (mode === "user-nick") return `${username} (${nick})`;
    if (mode === "nick-user") return `${nick} (${username})`;
    if (mode === "nick") return nick;
    return username;
}

function rewrite(d: any) {
    const name = renderName(d);
    if (!name) return;
    const current = d.member?.nick || d.author.global_name || d.author.username;
    if (name === current) return;
    if (d.member) d.member.nick = name;
    else d.author.global_name = name;
    return d;
}

export default definePlugin({
    name: "ShowMeYourName",
    description: "Display usernames next to nicks, or no nicks at all",
    authors: [Devs.Rini, Devs.TheKodeToad, Devs.rae],
    settings,

    gateway: {
        MESSAGE_CREATE: rewrite,
    },
});
