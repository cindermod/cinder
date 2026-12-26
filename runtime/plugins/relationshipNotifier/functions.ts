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

import { noticeAccountNow } from "@api/Notices";
import { getUniqueUsername, openUserProfile } from "@utils/discord";
import { ChannelType, RelationshipType } from "@vencord/discord-types/enums";
import { UserStore, UserUtils } from "@webpack/common";

import settings from "./settings";
import { ChannelDelete, GuildDelete, RelationshipRemove } from "./types";
import { deleteGroup, deleteGuild, getGroup, getGuild, GuildAvailabilityStore, knownName, notify } from "./utils";

// Cinder: the removals you make yourself, each by id for a minute. Vencord keeps only the last id,
// so a second removal before the first one's event came reported the first as done to you, and the
// marker of a request that failed stayed until that id was removed for real.
const MINE_MS = 60_000;
const manuallyRemovedFriends = new Map<string, number>();
const manuallyRemovedGuilds = new Map<string, number>();
const manuallyRemovedGroups = new Map<string, number>();
const mark = (m: Map<string, number>, id: string) => { m.set(id, Date.now()); };
function wasMine(m: Map<string, number>, id: string) {
    const at = m.get(id);
    m.delete(id);
    return at !== undefined && Date.now() - at < MINE_MS;
}

export const removeFriend = (id: string) => mark(manuallyRemovedFriends, id);
export const removeGuild = (id: string) => mark(manuallyRemovedGuilds, id);
export const removeGroup = (id: string) => mark(manuallyRemovedGroups, id);

export async function onRelationshipRemove({ relationship: { type, id } }: RelationshipRemove) {
    if (wasMine(manuallyRemovedFriends, id)) return;

    const who = noticeAccountNow();
    const me = UserStore.getCurrentUser()?.id;
    // Cinder: who it was, before the lists forget them. Shown when Discord can't be asked
    const known = knownName(id);
    const user = await UserUtils.getUser(id)
        .catch(() => null);
    // Cinder: another account can have signed in meanwhile, and it isn't about that one.
    if (UserStore.getCurrentUser()?.id !== me) return;
    const name = user ? getUniqueUsername(user) : known;

    switch (type) {
        case RelationshipType.FRIEND:
            if (settings.store.friends)
                notify(
                    `${name} removed you as a friend.`,
                    user?.getAvatarURL(undefined, undefined, false),
                    () => openUserProfile(id),
                    who
                );
            break;
        case RelationshipType.INCOMING_REQUEST:
            if (settings.store.friendRequestCancels)
                notify(
                    `A friend request from ${name} has been removed.`,
                    user?.getAvatarURL(undefined, undefined, false),
                    () => openUserProfile(id),
                    who
                );
            break;
    }
}

export function onGuildDelete({ guild: { id, unavailable } }: GuildDelete) {
    if (!settings.store.servers) return;
    if (unavailable || GuildAvailabilityStore.isUnavailable(id)) return;

    if (wasMine(manuallyRemovedGuilds, id)) {
        deleteGuild(id);
        return;
    }

    const guild = getGuild(id);
    if (guild) {
        deleteGuild(id);
        notify(`You were removed from the server ${guild.name}.`, guild.iconURL);
    }
}

export function onChannelDelete({ channel: { id, type } }: ChannelDelete) {
    if (!settings.store.groups) return;
    if (type !== ChannelType.GROUP_DM) return;

    if (wasMine(manuallyRemovedGroups, id)) {
        deleteGroup(id);
        return;
    }

    const group = getGroup(id);
    if (group) {
        deleteGroup(id);
        notify(`You were removed from the group ${group.name}.`, group.iconURL);
    }
}
