/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's FriendInvites (Devs.afn, Devs.Dziurwa).
 *
 * Vencord's three slash commands and messages. Cinder runs them when "/create friend invite" (etc.)
 * is sent, as Phoenix's command picker can't list them. The requests are the ones Discord's own
 * friend invite actions send (POST, GET and DELETE /users/@me/invites).
 */

import { ApplicationCommandInputType, sendBotMessage } from "@api/Commands";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { RestAPI } from "@webpack/common";

// Discord's FriendInvites actions, as Vencord calls them.
const FriendInvites = {
    createFriendInvite: () => RestAPI.post({ url: "/users/@me/invites", body: {} }).then(r => r.body),
    getAllFriendInvites: () => RestAPI.get({ url: "/users/@me/invites" }).then(r => (Array.isArray(r.body) ? r.body : []) as any[]),
    revokeFriendInvites: () => RestAPI.del({ url: "/users/@me/invites" }),
};

export default definePlugin({
    name: "FriendInvites",
    description: "Create and manage friend invite links via slash commands (/create friend invite, /view friend invites, /revoke friend invites).",
    tags: ["Friends", "Commands"],
    authors: [Devs.afn, Devs.Dziurwa],
    privacy: [],
    security: [],
    requires: ["gateway.inject"],
    commands: [
        {
            name: "create friend invite",
            description: "Generates a friend invite link.",
            inputType: ApplicationCommandInputType.BUILT_IN,

            execute: async (args, ctx) => {
                const invite = await FriendInvites.createFriendInvite();
                if (!ctx.isCurrent?.()) return;

                sendBotMessage(ctx.channel.id, {
                    content: `
                        discord.gg/${invite.code} ·
                        Expires: <t:${Math.round(new Date(invite.expires_at).getTime() / 1000)}:R> ·
                        Max uses: \`${invite.max_uses}\`
                    `.trim().replace(/\s+/g, " ")
                });
            }
        },
        {
            name: "view friend invites",
            description: "View a list of all generated friend invites.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute: async (_, ctx) => {
                const invites = await FriendInvites.getAllFriendInvites();
                if (!ctx.isCurrent?.()) return;
                const friendInviteList = invites.map(i =>
                    `
                    _discord.gg/${i.code}_ ·
                    Expires: <t:${Math.round(new Date(i.expires_at).getTime() / 1000)}:R> ·
                    Times used: \`${i.uses}/${i.max_uses}\`
                    `.trim().replace(/\s+/g, " ")
                );

                sendBotMessage(ctx.channel.id, {
                    content: friendInviteList.join("\n") || "You have no active friend invites!"
                });
            },
        },
        {
            name: "revoke friend invites",
            description: "Revokes all generated friend invites.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute: async (_, ctx) => {
                await FriendInvites.revokeFriendInvites();
                if (!ctx.isCurrent?.()) return;

                sendBotMessage(ctx.channel.id, {
                    content: "All friend invites have been revoked."
                });
            },
        },
    ]
});
