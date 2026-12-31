/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { loadingReady } from "cinder/stores";

import { onChannelDelete, onGuildDelete, onRelationshipRemove, removeFriend, removeGroup, removeGuild } from "./functions";
import settings from "./settings";
import { setGroupsComing, stopChecks, syncAndCheckGroups, syncAndRunChecks, syncFriends, syncGuilds, syncNewGroup } from "./utils";

export default definePlugin({
    name: "RelationshipNotifier",
    description: "Notifies you when a friend, group chat, or server removes you.",
    tags: ["Friends", "Notifications"],
    authors: [Devs.nick],
    uses: ["notice"],   // else a system notification
    privacy: [
        { text: "Keeps a list of your friends, servers and groups on this computer." },
    ],
    security: [],
    settings,

    // Cinder: Vencord patches Discord's own remove/leave/close functions so removals you make
    // yourself are not reported; here the REST requests that do them are watched instead.
    httpRequest: {
        "DELETE /users/@me/relationships/:id"(_, { path }) { removeFriend(path.split("/").pop()!); },
        "DELETE /users/@me/guilds/:id"(_, { path }) { removeGuild(path.split("/").pop()!); },
        "DELETE /channels/:id"(_, { path }) { removeGroup(path.split("/").pop()!.split("?")[0]); },
    },

    flux: {
        GUILD_CREATE: () => syncGuilds(),
        GUILD_DELETE: onGuildDelete,
        CHANNEL_CREATE: syncNewGroup,
        CHANNEL_DELETE: onChannelDelete,
        RELATIONSHIP_ADD: () => syncFriends(),
        RELATIONSHIP_UPDATE: () => syncFriends(),
        RELATIONSHIP_REMOVE(e) {
            onRelationshipRemove(e);
            syncFriends(undefined, e.relationship.id);
        },
        CONNECTION_OPEN() {
            setGroupsComing(true);
            return syncAndRunChecks();
        },
        READY_SUPPLEMENTAL() {
            setGroupsComing(false);
            return syncAndCheckGroups();
        }
    },

    async start() {
        setGroupsComing(false);
        setTimeout(() => {
            // A slow READY already knows the login but may still be filling both
            // lists. CONNECTION_OPEN runs the checks when they are complete.
            if (loadingReady()) return;
            syncAndRunChecks();
            syncAndCheckGroups();
        }, 5000);
    },

    stop: stopChecks,

    removeFriend,
    removeGroup,
    removeGuild
});
