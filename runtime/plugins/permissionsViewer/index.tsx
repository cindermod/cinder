/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's PermissionsViewer (Devs.Nuckyz, Devs.Ven).
 *
 * Vencord's three "View Permissions" items are in the same places: the user menu (in a server),
 * the channel menu and the server menu. Each opens Vencord's permissions modal: the roles (or
 * overwrites, or the member's roles) on the left, and what the selected one allows or denies on
 * the right. Not on Cinder yet: the button in the profile's role list (its popout), the
 * permission descriptions (an info tooltip on Discord), role icons and avatars, and the context
 * menus of the list. When Cinder has not seen the member's data, it is loaded with their profile in
 * this server (GET /users/:id/profile?guild_id=..., as Discord does when opening a profile).
 */

import { definePluginSettings } from "@api/Settings";
import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, GuildRoleStore, GuildStore, Menu, PermissionsBits, RestAPI, UserStore } from "@webpack/common";

import openRolesAndUsersPermissionsModal from "./components/RolesAndUsersPermissions";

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

export const enum PermissionOverwriteType {
    ROLE = 0,
    MEMBER = 1,
    OWNER = 2
}

const big = (v: any) => { try { return BigInt(v ?? 0); } catch { return 0n; } };

export function getSortedRolesForMember(guildId: string, member: any) {
    // The guild id is the @everyone role
    return GuildRoleStore.getSortedRoles(guildId)
        .filter((role: any) => role.id === guildId || member.roles?.includes(role.id));
}

export function sortUserRoles(roles: any[]) {
    switch (settings.store.permissionsSortOrder) {
        case PermissionsSortOrder.HighestRole:
            return roles.sort((a, b) => b.position - a.position);
        case PermissionsSortOrder.LowestRole:
            return roles.sort((a, b) => a.position - b.position);
        default:
            return roles;
    }
}

function sortPermissionOverwrites<T extends { id: string; type: number; }>(overwrites: T[], guildId: string) {
    const roles = GuildRoleStore.getRolesSnapshot(guildId);
    return overwrites.sort((a, b) => {
        if (a.type !== PermissionOverwriteType.ROLE || b.type !== PermissionOverwriteType.ROLE) return 0;
        return (roles[b.id]?.position ?? 0) - (roles[a.id]?.position ?? 0);
    });
}

async function getMember(guildId: string, userId: string) {
    const known = GuildMemberStore.getMember(guildId, userId);
    if (known) return known;
    const { body } = await RestAPI.get({ url: `/users/${userId}/profile`, query: { guild_id: guildId } });
    return body?.guild_member && { ...body.guild_member, userId };
}

const enum MenuItemParentType {
    User,
    Channel,
    Guild
}

async function viewPermissions(guildId: string, type: MenuItemParentType, id?: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) return;

    let permissions: any[], header: string;
    if (type === MenuItemParentType.User) {
        let member: any, asked = true;
        try { member = await getMember(guildId, id!); } catch (e: any) { asked = e?.status === 404; }
        if (!member) {
            showNotification({ title: "PermissionsViewer", body: asked ? "This user is not a member of this server" : "Couldn't ask Discord about this user, try again later" });
            return;
        }
        permissions = getSortedRolesForMember(guildId, member)
            .map((role: any) => ({ type: PermissionOverwriteType.ROLE, ...role, permissions: big(role.permissions) }));
        if ((guild.ownerId ?? guild.owner_id) === id) {
            permissions.push({
                type: PermissionOverwriteType.OWNER,
                permissions: Object.values(PermissionsBits as Record<string, bigint>).reduce((prev, curr) => prev | curr, 0n)
            });
        }
        const user = UserStore.getUser(id!);
        header = member.nick ?? GuildMemberStore.getNick(guildId, id!) ?? user?.username ?? id!;
    } else if (type === MenuItemParentType.Channel) {
        const channel = ChannelStore.getChannel(id!);
        if (!channel) return;
        const overwrites = Object.values(channel.permissionOverwrites ?? channel.permission_overwrites ?? {}) as any[];
        permissions = sortPermissionOverwrites(overwrites.map(({ id, allow, deny, type }) => ({
            type: Number(type),
            id,
            overwriteAllow: big(allow),
            overwriteDeny: big(deny)
        })), guildId);
        header = channel.name;
    } else {
        permissions = GuildRoleStore.getSortedRoles(guild.id)
            .map((role: any) => ({ type: PermissionOverwriteType.ROLE, ...role, permissions: big(role.permissions) }));
        header = guild.name;
    }

    openRolesAndUsersPermissionsModal(permissions, guild, header);
}

export default definePlugin({
    name: "PermissionsViewer",
    description: "View the permissions a user or channel has, and the roles of a server",
    tags: ["Servers", "Roles", "Utility"],
    authors: [Devs.Nuckyz, Devs.Ven],
    uses: ["image.paint", "menu.element"],
    privacy: [],
    security: [],
    settings,

    contextMenus: {
        "user-context"(children, { user, guildId }) {
            if (!user?.id || !guildId || !GuildStore.getGuild(guildId)) return;
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions" icon="ShieldUser"
                freshNavAction action={() => viewPermissions(guildId, MenuItemParentType.User, user.id)} />);
        },
        "channel-context"(children, { channel, guild }) {
            if (!channel?.id || !guild?.id) return;
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions" icon="ShieldLock"
                freshNavAction action={() => viewPermissions(guild.id, MenuItemParentType.Channel, channel.id)} />);
        },
        "guild-context"(children, { guild }) {
            if (!guild?.id) return;
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions" icon="Shield"
                freshNavAction action={() => viewPermissions(guild.id, MenuItemParentType.Guild)} />);
        },
    },
});
