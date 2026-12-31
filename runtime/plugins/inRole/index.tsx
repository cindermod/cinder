/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 nin0dev
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/inRole/index.tsx
//
// Different: a message that mentions several roles gets an entry for each (upstream has one, and only
// for a single role), and the role menu needs Discord's Developer Mode, which upstream turns on by
// itself. Cinder leaves that to the user.

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { EquicordDevs } from "@utils/constants";
import { getCurrentGuild } from "@utils/discord";
import { closeModal } from "@utils/modal";
import definePlugin from "@utils/types";
import type { GuildMember } from "@vencord/discord-types";
import { GuildMemberStore, GuildRoleStore, Menu } from "@webpack/common";

import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin, onLoginLost } from "cinder/stores";

import { showInRoleModal } from "./RoleMembersModal";

let active: { key: string; guild: string; role: string; } | undefined;
let unsubscribe: (() => void) | undefined;
let revision = 0;

function reset() {
    revision++;
    const old = active;
    active = undefined;
    if (old) closeModal(old.key);
}

function action(guild: string, id: string) {
    const login = currentLogin(), before = revision;
    return () => {
        if (before !== revision || !accountCertain() || login !== currentLogin() || getCurrentGuild()?.id !== guild) return;
        const role = GuildRoleStore.getRole(guild, id);
        if (!role) return;
        reset();
        const list = { key: "", guild, role: id };
        active = list;
        const current = () => active === list && accountCertain() && currentLogin() === login
            && getCurrentGuild()?.id === guild && !!GuildRoleStore.getRole(guild, id);
        // Discord leaves the server's own role out of members' assigned roles.
        const everyone = id === guild;
        const belongs = (member?: GuildMember) => !!member && (everyone || !!member.roles?.includes(id));
        const members = GuildMemberStore.getMembers(guild).filter(belongs);
        list.key = showInRoleModal(members, role, everyone, current,
            user => belongs(GuildMemberStore.getMember(guild, user)),
            () => { if (active === list) active = undefined; });
    };
}

const MAX_ENTRIES = 5;

export default definePlugin({
    name: "InRole",
    description: "Know who is in a role with the role context menu or /inrole command. Only members Discord has loaded are listed: in a big server without mod permissions that is about 100 online ones, and more after scrolling through the member list. The role menu needs Developer Mode.",
    tags: ["Commands", "Roles"],
    authors: [EquicordDevs.nin0dev],   // private-check: ok, the author's public credit
    privacy: [],
    security: [],

    start() {
        const accounts = onAccountsChange(() => { if (!accountCertain()) reset(); });
        const lost = onLoginLost(reset);
        unsubscribe = () => { accounts(); lost(); };
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        reset();
    },
    flux: {
        READY: reset,
        RESUMED: reset,
        LOGOUT: reset,
        CHANNEL_SELECT() { if (active && getCurrentGuild()?.id !== active.guild) reset(); },
        GUILD_DELETE({ guild }: any) { if (active && guild?.id === active.guild) reset(); },
        GUILD_ROLE_DELETE({ guildId, roleId }: any) { if (active && active.guild === guildId && active.role === roleId) reset(); },
    },

    commands: [
        {
            name: "inrole",
            description: "Know who is in a role",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "role",
                    description: "The role",
                    type: ApplicationCommandOptionType.ROLE,
                    required: true
                },
            ],
            execute: (args, ctx) => {
                if (!accountCertain()) return;
                if (!ctx.guild) {
                    return void sendBotMessage(ctx.channel.id, { content: "Make sure that you are in a server." });
                }
                const role = GuildRoleStore.getRole(ctx.guild.id, findOption(args, "role", ""));
                if (!role) return void sendBotMessage(ctx.channel.id, { content: "That role isn't in this server." });
                action(ctx.guild.id, role.id)();
            }
        }
    ],

    contextMenus: {
        "dev-context"(children, { id }: { id: string; }) {
            const guild = getCurrentGuild();
            const role = guild && GuildRoleStore.getRole(guild.id, id);
            if (!role || !accountCertain()) return;
            children.push(<Menu.MenuItem id="vc-view-inrole" label="View Members in Role" icon="Group" action={action(guild.id, role.id)} />);
        },
        message(children, { message }: { message: any; }) {
            const guild = getCurrentGuild();
            if (!guild || !accountCertain() || !message?.content || message.deleted) return;
            if (message.guild_id && message.guild_id !== guild.id) return;
            const ids = new Set([...message.content.matchAll(/<@&(\d+)>/g)].map(m => m[1]));
            const roles = GuildRoleStore.getManyRoles(guild.id, [...ids]).slice(0, MAX_ENTRIES);
            const group = findGroupChildrenByChildId("copy-text", children) ?? children;
            roles.forEach((role: any, i: number) => group.push(
                <Menu.MenuItem id={`vc-inrole-${i}`} freshMessageAction label={`View Members in ${role.id === guild.id ? "Everyone" : role.name}`} icon="Group" action={action(guild.id, role.id)} />
            ));
        }
    }
});
