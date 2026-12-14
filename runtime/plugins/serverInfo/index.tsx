/*
 * Cinder port of Vencord's ServerInfo (Devs.Ven, Devs.Nuckyz).
 *
 * Phoenix exposes no server context menu or modals yet, so "Server Info" is a message menu item on
 * messages in a server. It copies what Vencord's modal shows to the clipboard (the Server Info
 * tab: owner, creation and join dates, vanity link, locale, verification level, boosts, channel
 * and role counts, icon and banner links; then the Friends, Blocked Users and Ignored Users tabs)
 * and shows a notification with the main facts. The user lists only include members Cinder has
 * seen (Vencord asks Discord for the missing ones over the gateway, which Cinder cannot yet).
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelStore, Clipboard, GuildMemberStore, GuildRoleStore, GuildStore, Menu, RelationshipStore, UserStore, UserUtils } from "@webpack/common";

const DISCORD_EPOCH = 1420070400000n;
const extractTimestamp = (id: string) => Number((BigInt(id) >> 22n) + DISCORD_EPOCH);

const pad = (n: number) => String(n).padStart(2, "0");
function renderTimestamp(timestamp: number) {
    const d = new Date(timestamp);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const userName = (id: string) => {
    const u = UserStore.getUser(id);
    if (!u) return id;
    return RelationshipStore.getNickname(id) || u.globalName || u.username;
};

function userList(guildId: string, ids: string[]) {
    return ids.filter(id => GuildMemberStore.isMember(guildId, id)).map(userName);
}

async function openGuildInfo(guildId: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) return;

    const owner = await UserUtils.getUser(guild.owner_id).catch(() => null);
    const iconUrl = guild.icon && `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.${guild.icon.startsWith("a_") ? "gif" : "png"}?size=512`;
    const bannerUrl = guild.banner && `https://cdn.discordapp.com/banners/${guild.id}/${guild.banner}.${guild.banner.startsWith("a_") ? "gif" : "png"}?size=1024`;
    const channelCount = Object.values(ChannelStore.getMutableGuildChannelsForGuild(guild.id) as Record<string, any>)
        .filter(c => !c.isThread?.()).length;

    const Fields: Record<string, string> = {
        "Server Owner": owner ? `${owner.username} (${owner.id})` : guild.owner_id ?? "?",
        "Created At": renderTimestamp(extractTimestamp(guild.id)),
        "Joined At": guild.joined_at ? renderTimestamp(Date.parse(guild.joined_at)) : "-", // Not available in lurked guild
        "Vanity Link": guild.vanity_url_code ? `discord.gg/${guild.vanity_url_code}` : "-",
        "Preferred Locale": guild.preferred_locale || "-",
        "Verification Level": ["None", "Low", "Medium", "High", "Highest"][guild.verification_level] || "?",
        "Server Boosts": `${guild.premium_subscription_count ?? 0} (Level ${guild.premium_tier ?? 0})`,
        "Channels": String(channelCount || "?"),
        "Roles": String(GuildRoleStore.getSortedRoles(guild.id).length - 1), // - @everyone
    };
    if (iconUrl) Fields.Icon = iconUrl;
    if (bannerUrl) Fields.Banner = bannerUrl;

    const lists: [string, string[]][] = [
        ["Friends", userList(guild.id, RelationshipStore.getFriendIDs())],
        ["Blocked Users", userList(guild.id, RelationshipStore.getBlockedIDs())],
        ["Ignored Users", userList(guild.id, RelationshipStore.getIgnoredIDs())],
    ];

    const text = [
        guild.name,
        ...(guild.description ? [guild.description] : []),
        "",
        ...Object.entries(Fields).map(([name, value]) => `${name}: ${value}`),
        "",
        ...lists.map(([name, users]) => `${name} (${users.length}): ${users.join(", ") || "-"}`),
    ].join("\n");

    Clipboard.copy(text);
    showNotification({
        title: guild.name,
        body: `Owner: ${Fields["Server Owner"]}\nCreated: ${Fields["Created At"]} · Boosts: ${Fields["Server Boosts"]}\nServer info copied to clipboard`,
    });
}

export default definePlugin({
    name: "ServerInfo",
    description: "Allows you to view info about a server",
    tags: ["Servers", "Utility"],
    authors: [Devs.Ven, Devs.Nuckyz],
    searchTerms: ["guild", "info", "ServerProfile"],

    contextMenus: {
        message(children, { message }) {
            const guildId = message?.channel_id && ChannelStore.getChannel(message.channel_id)?.guild_id;
            if (!guildId || !GuildStore.getGuild(guildId)) return;
            const group = findGroupChildrenByChildId("copy-id", children) ?? children;
            group.push(
                <Menu.MenuItem
                    id="vc-server-info"
                    label="Server Info"
                    icon="CircleInformation"
                    action={() => openGuildInfo(guildId)}
                />
            );
        },
    },
});
