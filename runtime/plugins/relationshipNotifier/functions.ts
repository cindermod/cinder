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
import { accountCertain, accountGeneration, privateChannelsComplete } from "cinder/stores";

import settings from "./settings";
import { ChannelDelete, GuildDelete, RelationshipRemove } from "./types";
import { currentRun, deleteGroup, deleteGuild, getGroup, getGuild, GuildAvailabilityStore, knownName, notify } from "./utils";

// Cinder: the removals you make yourself, each by id for a minute. Vencord keeps only the last id,
// so a second removal before the first one's event came reported the first as done to you, and the
// marker of a request that failed stayed until that id was removed for real.
const MINE_MS = 60_000;
const manuallyRemovedFriends = new Map<string, number>();
const manuallyRemovedGuilds = new Map<string, number>();
const manuallyRemovedGroups = new Map<string, number>();
let manualOwner: number | undefined;
function selectAccount() {
    const current = accountGeneration();
    if (manualOwner === current) return;
    manualOwner = current;
    manuallyRemovedFriends.clear();
    manuallyRemovedGroups.clear();
    manuallyRemovedGuilds.clear();
}
function mark(m: Map<string, number>, id: string) {
    if (!accountCertain()) return;
    selectAccount();
    const now = Date.now();
    for (const [key, at] of m) if (now - at >= MINE_MS) m.delete(key);
    m.set(id, now);
}
function wasMine(m: Map<string, number>, id: string) {
    selectAccount();
    const at = m.get(id);
    m.delete(id);
    return at !== undefined && Date.now() - at < MINE_MS;
}

export const removeFriend = (id: string) => mark(manuallyRemovedFriends, id);
export const removeGuild = (id: string) => mark(manuallyRemovedGuilds, id);
export const removeGroup = (id: string) => mark(manuallyRemovedGroups, id);

export async function onRelationshipRemove({ relationship: { type, id } }: RelationshipRemove) {
    if (!accountCertain() || wasMine(manuallyRemovedFriends, id)) return;
    const generation = accountGeneration();
    const started = currentRun();

    const who = noticeAccountNow();
    const me = UserStore.getCurrentUser()?.id;
    // Cinder: who it was, before the lists forget them. Shown when Discord can't be asked
    const known = knownName(id);
    const user = await UserUtils.getUser(id)
        .catch(() => null);
    // Cinder: another account can have signed in meanwhile, and it isn't about that one.
    if (started !== currentRun() || !accountCertain() || generation !== accountGeneration() || UserStore.getCurrentUser()?.id !== me) return;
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
    if (!accountCertain() || unavailable || GuildAvailabilityStore.isUnavailable(id)) return;
    const guild = getGuild(id);
    deleteGuild(id);
    if (!wasMine(manuallyRemovedGuilds, id) && settings.store.servers && guild)
        notify(`You were removed from the server ${guild.name}.`, guild.iconURL);
}

export function onChannelDelete({ channel: { id, type } }: ChannelDelete) {
    if (!accountCertain() || type !== ChannelType.GROUP_DM) return;
    const group = getGroup(id);
    const mine = wasMine(manuallyRemovedGroups, id);
    // A group we have not seen yet may still have a saved name. Leave
    // that entry for the full comparison unless this deletion was ours.
    if (!group && !mine && settings.store.groups && !privateChannelsComplete()) return;
    deleteGroup(id);
    if (!mine && settings.store.groups && group)
        notify(`You were removed from the group ${group.name}.`, group.iconURL);
}
