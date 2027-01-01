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

import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin, GuildAvailabilityStore } from "cinder/stores";

import openRolesAndUsersPermissionsModal from "./components/RolesAndUsersPermissions";

export const enum PermissionsSortOrder {
    HighestRole,
    LowestRole
}

export const settings = definePluginSettings({
    permissionsSortOrder: {
        description: "Role order when viewing a member's permissions",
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
        // Comparing members as equal to every role can leave roles out of order.
        if (a.type !== b.type) return a.type - b.type;
        if (a.type !== PermissionOverwriteType.ROLE) return 0;
        return (roles[b.id]?.position ?? 0) - (roles[a.id]?.position ?? 0);
    });
}

async function getMember(guildId: string, userId: string) {
    const known = GuildMemberStore.getMember(guildId, userId);
    if (Array.isArray(known?.roles)) return known;
    const { body } = await RestAPI.get({ url: `/users/${userId}/profile`, query: { guild_id: guildId } });
    return body?.guild_member && { ...body.guild_member, userId };
}

const enum MenuItemParentType {
    User,
    Channel,
    Guild
}

let pending: { guildId: string; userId: string; } | undefined;
let unsubscribe: (() => void) | undefined;

function currentGuild(guildId: string) {
    if (accountCertain() && !GuildAvailabilityStore.isUnavailable(guildId)) return GuildStore.getGuild(guildId);
}

async function viewPermissions(guildId: string, type: MenuItemParentType, id?: string) {
    // A newer selection replaces the pending one even if its data is already cached.
    pending = undefined;
    let guild = currentGuild(guildId);
    if (!guild) return;

    let permissions: any[], header: string;
    if (type === MenuItemParentType.User) {
        const login = currentLogin();
        const lookup = pending = { guildId, userId: id! };
        let member: any, asked = true;
        try { member = await getMember(guildId, id!); } catch (e: any) { asked = e?.status === 404; }
        if (pending !== lookup) return;
        pending = undefined;
        guild = currentGuild(guildId);
        if (!guild || currentLogin() !== login) return;
        // The store also has partial members. A nickname alone cannot replace profile roles.
        const current = GuildMemberStore.getMember(guildId, id!);
        if (Array.isArray(current?.roles)) member = current;
        if (!member) {
            showNotification({ title: "PermissionsViewer", body: asked ? "This user is not a member of this server" : "Couldn't ask Discord about this user, try again later" });
            return;
        }
        permissions = sortUserRoles(getSortedRolesForMember(guildId, member))
            .map((role: any) => ({ type: PermissionOverwriteType.ROLE, ...role, permissions: big(role.permissions) }));
        if ((guild.ownerId ?? guild.owner_id) === id) {
            permissions.push({
                type: PermissionOverwriteType.OWNER,
                permissions: Object.values(PermissionsBits as Record<string, bigint>).reduce((prev, curr) => prev | curr, 0n)
            });
        }
        const user = UserStore.getUser(id!);
        header = current?.nick ?? member.nick ?? GuildMemberStore.getNick(guildId, id!) ?? user?.username ?? id!;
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

    start() {
        unsubscribe = onAccountsChange(() => { if (!accountCertain()) pending = undefined; });
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        pending = undefined;
    },
    flux: {
        GUILD_DELETE({ guild }) {
            if (pending?.guildId === guild.id) pending = undefined;
        },
        GUILD_MEMBER_REMOVE({ guildId, user }) {
            if (pending && pending.guildId === guildId && pending.userId === user?.id) pending = undefined;
        },
    },

    contextMenus: {
        "user-context"(children, { user, guildId }) {
            if (!user?.id || !guildId || !currentGuild(guildId)) return;
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions" icon="ShieldUser"
                freshNavAction action={() => viewPermissions(guildId, MenuItemParentType.User, user.id)} />);
        },
        "channel-context"(children, { channel, guild }) {
            if (!channel?.id || !guild?.id || !currentGuild(guild.id)) return;
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions" icon="ShieldLock"
                freshNavAction action={() => viewPermissions(guild.id, MenuItemParentType.Channel, channel.id)} />);
        },
        "guild-context"(children, { guild }) {
            if (!guild?.id || !currentGuild(guild.id)) return;
            children.push(<Menu.MenuItem id="perm-viewer-permissions" label="View Permissions" icon="Shield"
                freshNavAction action={() => viewPermissions(guild.id, MenuItemParentType.Guild)} />);
        },
    },
});
