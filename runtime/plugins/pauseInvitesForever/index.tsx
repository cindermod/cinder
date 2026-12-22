/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's PauseInvitesForever (Devs.Dolfies, Devs.amia).
 *
 * Phoenix has no Security Actions modal for Cinder to add the "Pause Indefinitely." link to, so it
 * is a message menu item, "Pause Invites Indefinitely", on messages in a server, shown when Vencord
 * shows the link: invites are not paused yet and you can manage roles there. It only runs when
 * clicked: like Vencord it adds INVITES_DISABLED to the server's features (PATCH /guilds/:id), but
 * it reads the current feature list from Discord first (GET /guilds/:id) rather than from the
 * gateway cache, so a stale list can never turn other features off. The result is shown in a
 * notification. Invites are resumed from Discord's own invite settings, as with Vencord.
 */

import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import { hasGuildFeature } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { ChannelStore, GuildStore, Menu, PermissionsBits, PermissionStore, RestAPI } from "@webpack/common";

const logger = new Logger("PauseInvitesForever");
const pending = new Set<string>();

function showDisableInvites(guildId: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) return false;

    return (
        !hasGuildFeature(guild, "INVITES_DISABLED") &&
        PermissionStore.can(PermissionsBits.MANAGE_ROLES, guild)
    );
}

async function disableInvites(guildId: string) {
    if (pending.has(guildId)) return;
    pending.add(guildId);
    const name = GuildStore.getGuild(guildId)?.name ?? "this server";
    try {
        const { body: guild } = await RestAPI.get({ url: `/guilds/${guildId}` });
        if (!Array.isArray(guild?.features) || guild.features.some((f: any) => typeof f !== "string"))
            throw new Error("Discord did not return the server's features");
        if (guild.features.includes("INVITES_DISABLED")) {
            showNotification({ title: name, body: "Invites are already paused" });
            return;
        }
        const features = [...guild.features, "INVITES_DISABLED"];
        await RestAPI.patch({
            url: `/guilds/${guildId}`,
            body: { features },
        });
        showNotification({ title: name, body: "Invites paused indefinitely" });
    } catch (e: any) {
        logger.error("Pausing invites failed:", e?.message ?? e);
        showNotification({ title: name, body: `Could not pause invites${e?.body?.message ? `: ${e.body.message}` : ""}` });
    } finally {
        pending.delete(guildId);
    }
}

export default definePlugin({
    name: "PauseInvitesForever",
    searchTerms: ["DisableInvitesForever"],
    description: "Brings back the option to pause invites indefinitely that stupit Discord removed.",
    requires: ["gateway.servers"],
    tags: ["Servers"],
    authors: [Devs.Dolfies, Devs.amia],

    contextMenus: {
        message(children, { message }) {
            const guildId = message?.channel_id && ChannelStore.getChannel(message.channel_id)?.guild_id;
            if (!guildId || !showDisableInvites(guildId)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-pause-invites"
                    label="Pause Invites Indefinitely"
                    icon="Pause"
                    color="danger"
                    action={() => disableInvites(guildId)}
                />
            );
        },
    },
});
