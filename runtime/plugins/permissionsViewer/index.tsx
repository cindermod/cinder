/*
 * Cinder port of Vencord's PermissionsViewer (Devs.Nuckyz, Devs.Ven).
 *
 * Phoenix exposes only the message menu and has no modals or popouts yet, so Vencord's three
 * "View Permissions" items (user, channel and server menus) are message menu items on messages in
 * a server: for the author, for the message's channel, and for the server. Each copies what
 * Vencord's modal or popout shows to the clipboard, as text, and shows a notification:
 *   - author: their roles and each permission with the role granting it (sorted by
 *     "permissionsSortOrder", owner first), like the popout in the user profile;
 *   - channel: every permission overwrite with its allowed and denied permissions;
 *   - server: every role with its permissions.
 * When Cinder has not seen the author's member data, it is loaded with their profile in this
 * server (GET /users/:id/profile?guild_id=..., as Discord does when opening a profile).
 */

import { definePluginSettings } from "@api/Settings";
import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, Clipboard, GuildMemberStore, GuildRoleStore, GuildStore, Menu, PermissionsBits, RestAPI, UserStore } from "@webpack/common";

export const enum PermissionsSortOrder {
    HighestRole,
    LowestRole
}

export const settings = definePluginSettings({
    permissionsSortOrder: {
        description: "The sort method used for defining which role grants an user a certain permission",
        type: OptionType.SELECT,
        options: [
            { label: "Highest Role", value: PermissionsSortOrder.HighestRole, default: true },
            { label: "Lowest Role", value: PermissionsSortOrder.LowestRole }
        ]
    },
});

// Discord's permission titles (Vencord reads them from Discord's permission spec map).
const TITLES: Record<string, string> = {
    CREATE_INSTANT_INVITE: "Create Invite", KICK_MEMBERS: "Kick Members", BAN_MEMBERS: "Ban Members",
    ADMINISTRATOR: "Administrator", MANAGE_CHANNELS: "Manage Channels", MANAGE_GUILD: "Manage Server",
    ADD_REACTIONS: "Add Reactions", VIEW_AUDIT_LOG: "View Audit Log", PRIORITY_SPEAKER: "Priority Speaker",
    STREAM: "Video", VIEW_CHANNEL: "View Channels", SEND_MESSAGES: "Send Messages",
    SEND_TTS_MESSAGES: "Send Text-to-Speech Messages", MANAGE_MESSAGES: "Manage Messages", EMBED_LINKS: "Embed Links",
    ATTACH_FILES: "Attach Files", READ_MESSAGE_HISTORY: "Read Message History",
    MENTION_EVERYONE: "Mention @everyone, @here, and All Roles", USE_EXTERNAL_EMOJIS: "Use External Emoji",
    VIEW_GUILD_ANALYTICS: "View Server Insights", CONNECT: "Connect", SPEAK: "Speak", MUTE_MEMBERS: "Mute Members",
    DEAFEN_MEMBERS: "Deafen Members", MOVE_MEMBERS: "Move Members", USE_VAD: "Use Voice Activity",
    CHANGE_NICKNAME: "Change Nickname", MANAGE_NICKNAMES: "Manage Nicknames", MANAGE_ROLES: "Manage Roles",
    MANAGE_WEBHOOKS: "Manage Webhooks", MANAGE_GUILD_EXPRESSIONS: "Manage Expressions",
    USE_APPLICATION_COMMANDS: "Use Application Commands", REQUEST_TO_SPEAK: "Request to Speak",
    MANAGE_EVENTS: "Manage Events", MANAGE_THREADS: "Manage Threads", CREATE_PUBLIC_THREADS: "Create Public Threads",
    CREATE_PRIVATE_THREADS: "Create Private Threads", USE_EXTERNAL_STICKERS: "Use External Stickers",
    SEND_MESSAGES_IN_THREADS: "Send Messages in Threads", USE_EMBEDDED_ACTIVITIES: "Use Activities",
    MODERATE_MEMBERS: "Timeout Members", VIEW_CREATOR_MONETIZATION_ANALYTICS: "View Server Subscription Insights",
    USE_SOUNDBOARD: "Use Soundboard", CREATE_GUILD_EXPRESSIONS: "Create Expressions", CREATE_EVENTS: "Create Events",
    USE_EXTERNAL_SOUNDS: "Use External Sounds", SEND_VOICE_MESSAGES: "Send Voice Messages",
    SET_VOICE_CHANNEL_STATUS: "Set Voice Channel Status", SEND_POLLS: "Create Polls", USE_EXTERNAL_APPS: "Use External Apps",
    PIN_MESSAGES: "Pin Messages", BYPASS_SLOWMODE: "Bypass Slowmode",
};
const BITS = Object.entries(PermissionsBits as Record<string, bigint>);
const title = (name: string) => TITLES[name] ?? name;
const big = (v: any) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
const namesOf = (perms: bigint) => BITS.filter(([, bit]) => (perms & bit) === bit).map(([name]) => title(name));

function getSortedRolesForMember(guildId: string, member: any) {
    // The guild id is the @everyone role
    return GuildRoleStore.getSortedRoles(guildId)
        .filter((role: any) => role.id === guildId || member.roles?.includes(role.id));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function sortUserRoles(roles: any[]) {
    switch (settings.store.permissionsSortOrder) {
        case PermissionsSortOrder.HighestRole:
            return roles.sort((a, b) => b.position - a.position);
        case PermissionsSortOrder.LowestRole:
            return roles.sort((a, b) => a.position - b.position);
        default:
            return roles;
    }
}

function report(header: string, lines: string[], summary: string) {
    Clipboard.copy([`${header} Permissions`, "", ...lines].join("\n"));
    showNotification({ title: `${header} Permissions`, body: `${summary}\nCopied to clipboard` });
}

async function getMember(guildId: string, userId: string) {
    const known = GuildMemberStore.getMember(guildId, userId);
    if (known) return known;
    const { body } = await RestAPI.get({ url: `/users/${userId}/profile`, query: { guild_id: guildId } });
    return body?.guild_member && { ...body.guild_member, userId };
}

async function viewUserPermissions(guildId: string, userId: string) {
    const guild = GuildStore.getGuild(guildId);
    let member: any;
    try { member = await getMember(guildId, userId); } catch { }
    if (!guild || !member) {
        showNotification({ title: "PermissionsViewer", body: "This user is not a member of this server" });
        return;
    }

    const userRoles = getSortedRolesForMember(guildId, member);
    const userPermissions: { permission: string; roleName: string; rolePosition: number; }[] = [];
    if (guild.owner_id === userId)
        userPermissions.push({ permission: "Server Owner", roleName: "Owner", rolePosition: Infinity });

    sortUserRoles(userRoles);
    for (const [name, bit] of BITS) {
        for (const { permissions, position, name: roleName } of userRoles) {
            if ((big(permissions) & bit) === bit) {
                userPermissions.push({ permission: title(name), roleName, rolePosition: position });
                break;
            }
        }
    }
    userPermissions.sort((a, b) => b.rolePosition - a.rolePosition);

    const user = UserStore.getUser(userId);
    const header = member.nick ?? user?.globalName ?? user?.username ?? userId;
    const sortName = settings.store.permissionsSortOrder === PermissionsSortOrder.LowestRole ? "Lowest Role" : "Highest Role";
    report(header, [
        `Roles: ${userRoles.map((r: any) => r.name).join(", ")}`,
        "",
        `Permissions (sorting by ${sortName}):`,
        ...userPermissions.map(p => `- ${p.permission} (${p.roleName})`),
    ], `${plural(userRoles.length, "role")}, ${plural(userPermissions.length, "permission")}`);
}

function viewChannelPermissions(guildId: string, channelId: string) {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return;
    const roles = GuildRoleStore.getRolesSnapshot(guildId);
    const overwrites = [...(channel.permission_overwrites ?? [])].sort((a: any, b: any) => {
        if (a.type !== 0 || b.type !== 0) return 0;
        return (roles[b.id]?.position ?? 0) - (roles[a.id]?.position ?? 0);
    });
    const lines = overwrites.flatMap((o: any) => {
        const who = o.type === 0
            ? (o.id === guildId ? "@everyone" : `@${roles[o.id]?.name ?? o.id}`)
            : (UserStore.getUser(o.id)?.username ?? o.id);
        const allowed = namesOf(big(o.allow)), denied = namesOf(big(o.deny));
        return [
            who,
            `  Allowed: ${allowed.join(", ") || "-"}`,
            `  Denied: ${denied.join(", ") || "-"}`,
        ];
    });
    report(`#${channel.name}`, lines.length ? lines : ["No permission overwrites (synced with the server roles)"], plural(overwrites.length, "permission overwrite"));
}

function viewGuildPermissions(guildId: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) return;
    const roles = GuildRoleStore.getSortedRoles(guildId);
    const lines = roles.flatMap((r: any) => [r.name, `  ${namesOf(big(r.permissions)).join(", ") || "-"}`]);
    report(guild.name, lines, plural(roles.length, "role"));
}

export default definePlugin({
    name: "PermissionsViewer",
    description: "View the permissions a user or channel has, and the roles of a server",
    tags: ["Servers", "Roles", "Utility"],
    authors: [Devs.Nuckyz, Devs.Ven],
    settings,

    contextMenus: {
        message(children, { message }) {
            const channel = message?.channel_id && ChannelStore.getChannel(message.channel_id);
            const guildId = channel?.guild_id;
            const guild = guildId && GuildStore.getGuild(guildId);
            if (!guild) return;

            const author = message.author;
            const items = [
                author?.id && !message.webhook_id && (
                    <Menu.MenuItem id="perm-viewer-user" label={UserStore.getUser(author.id)?.globalName ?? author.global_name ?? author.username} icon="ShieldUser"
                        action={() => viewUserPermissions(guildId, author.id)} />
                ),
                <Menu.MenuItem id="perm-viewer-channel" label={`#${channel.name}`} icon="ShieldLock"
                    action={() => viewChannelPermissions(guildId, channel.id)} />,
                <Menu.MenuItem id="perm-viewer-guild" label={guild.name} icon="Shield"
                    action={() => viewGuildPermissions(guildId)} />,
            ];
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions">{items}</Menu.MenuItem>);
        },
    },
});
