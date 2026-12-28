/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ServerInfo (Devs.Ven, Devs.Nuckyz).
 *
 * "Server Info" in the server menu opens Vencord's modal: the Server Info tab (owner, creation and
 * join dates, vanity link, locale, verification level, boosts, channel and role counts) and the
 * Friends, Blocked Users and Ignored Users tabs. Not on Cinder yet: images (the server icon is
 * its acronym, no banner or avatars), and the user tabs only list members Cinder has seen (Vencord
 * asks Discord for the missing ones over the gateway).
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { GuildStore, Menu } from "@webpack/common";
import { accountCertain, GuildAvailabilityStore } from "cinder/stores";

import { openGuildInfoModal } from "./GuildInfoModal";

function currentGuild(id: string) {
    if (!accountCertain() || GuildAvailabilityStore.isUnavailable(id)) return;
    const guild = GuildStore.getGuild(id);
    return typeof guild?.name === "string" && guild.name ? guild : undefined;
}

export default definePlugin({
    name: "ServerInfo",
    description: "Allows you to view info about a server",
    tags: ["Servers", "Utility"],
    authors: [Devs.Ven, Devs.Nuckyz],
    uses: ["image.paint"],
    privacy: [],
    security: [],
    searchTerms: ["guild", "info", "ServerProfile"],

    contextMenus: {
        "guild-context"(children, { guild }) {
            const id = guild?.id;
            if (!id || !currentGuild(id)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-server-info"
                    label="Server Info"
                    icon="CircleInformation"
                    freshNavAction action={() => {
                        const current = currentGuild(id);
                        if (current) openGuildInfoModal(current);
                    }}
                />
            );
        },
    },
});
