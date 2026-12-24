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
import definePlugin from "@utils/types";
import { GuildMemberStore, GuildRoleStore, Menu } from "@webpack/common";

import { showInRoleModal } from "./RoleMembersModal";

const open = (guildId: string, role: any) =>
    showInRoleModal(GuildMemberStore.getMembers(guildId).filter((m: any) => m.roles?.includes(role.id)), role);

const MAX_ENTRIES = 5;

export default definePlugin({
    name: "InRole",
    description: "Know who is in a role with the role context menu or /inrole command. Only members Discord has loaded are listed: in a big server without mod permissions that is about 100 online ones, and more after scrolling through the member list. The role menu needs Developer Mode.",
    tags: ["Commands", "Roles"],
    authors: [EquicordDevs.nin0dev],   // private-check: ok, the author's public credit
    privacy: [],
    security: [],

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
                if (!ctx.guild) {
                    return void sendBotMessage(ctx.channel.id, { content: "Make sure that you are in a server." });
                }
                const role = GuildRoleStore.getRole(ctx.guild.id, findOption(args, "role", ""));
                if (!role) return void sendBotMessage(ctx.channel.id, { content: "That role isn't in this server." });
                open(ctx.guild.id, role);
            }
        }
    ],

    contextMenus: {
        "dev-context"(children, { id }: { id: string; }) {
            const guild = getCurrentGuild();
            const role = guild && GuildRoleStore.getRole(guild.id, id);
            if (!role) return;
            children.push(<Menu.MenuItem id="vc-view-inrole" label="View Members in Role" icon="Group" action={() => open(guild.id, role)} />);
        },
        message(children, { message }: { message: any; }) {
            const guild = getCurrentGuild();
            if (!guild || !message?.content) return;
            const ids = new Set([...message.content.matchAll(/<@&(\d+)>/g)].map(m => m[1]));
            const roles = GuildRoleStore.getManyRoles(guild.id, [...ids]).slice(0, MAX_ENTRIES);
            const group = findGroupChildrenByChildId("copy-text", children) ?? children;
            roles.forEach((role: any, i: number) => group.push(
                <Menu.MenuItem id={`vc-inrole-${i}`} label={`View Members in ${role.name}`} icon="Group" action={() => open(guild.id, role)} />
            ));
        }
    }
});
