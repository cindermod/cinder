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

import * as DataStore from "@api/DataStore";
import { NoticeColors, noticeAccountNow, showNotice } from "@api/Notices";
import { showNotification } from "@api/Notifications";
import { getUniqueUsername, openUserProfile } from "@utils/discord";
import { FluxStore } from "@vencord/discord-types";
import { ChannelType, RelationshipType } from "@vencord/discord-types/enums";
import { findStoreLazy } from "@webpack";
import { ChannelStore, GuildMemberStore, GuildStore, RelationshipStore, UserStore, UserUtils } from "@webpack/common";

import settings from "./settings";
import { SimpleGroupChannel, SimpleGuild } from "./types";

export const GuildAvailabilityStore = findStoreLazy("GuildAvailabilityStore") as FluxStore & {
    totalGuilds: number;
    totalUnavailableGuilds: number;
    unavailableGuilds: string[];
    isUnavailable(guildId: string): boolean;
};

const guilds = new Map<string, SimpleGuild>();
const groups = new Map<string, SimpleGroupChannel>();
const friends = {
    friends: [] as string[],
    requests: [] as string[],
    // Cinder: the name each had at the last look, so a notice can still say who it was when Discord can't be asked. Saved
    // only on this PC, with the lists, and only for who is in them: whoever left goes with the next save
    names: {} as Record<string, string>
};
type SavedFriends = Record<"friends" | "requests", string[]> & { names?: Record<string, string>; };

// Cinder: who it was, when Discord can't be asked about them (no connection, or the look-ups are paused for a while):
// the name from the store, else the one saved at the last look, else the id. The notice is shown anyway, as it is never
// found again: the new lists are saved already.
export function knownName(id: string, saved: Record<string, string> | undefined = friends.names) {
    const user = UserStore.getUser(id);
    return user ? getUniqueUsername(user) : saved?.[id] ?? id;
}

const guildsKey = () => `relationship-notifier-guilds-${UserStore.getCurrentUser().id}`;
const groupsKey = () => `relationship-notifier-groups-${UserStore.getCurrentUser().id}`;
const friendsKey = () => `relationship-notifier-friends-${UserStore.getCurrentUser().id}`;

async function runMigrations() {
    DataStore.delMany(["relationship-notifier-guilds", "relationship-notifier-groups", "relationship-notifier-friends"]);
}

export async function syncAndRunChecks() {
    const who = noticeAccountNow();
    await runMigrations();
    if (UserStore.getCurrentUser() == null) return;
    // Cinder: another account can sign in while a name is looked up. The rest of the lists isn't about that one, which has a
    // check of its own.
    const me = UserStore.getCurrentUser().id;
    const switched = () => UserStore.getCurrentUser()?.id !== me;

    const [oldGuilds, oldFriends] = await DataStore.getMany([
        guildsKey(),
        friendsKey()
    ]) as [Map<string, SimpleGuild> | undefined, SavedFriends | undefined];

    await Promise.all([syncGuilds(), syncFriends(oldFriends?.names)]);

    if (settings.store.offlineRemovals) {
        if (settings.store.servers && oldGuilds?.size) {
            for (const [id, guild] of oldGuilds) {
                if (!guilds.has(id) && !GuildAvailabilityStore.isUnavailable(id))
                    notify(`You are no longer in the server ${guild.name}.`, guild.iconURL, undefined, who);
            }
        }

        if (settings.store.friends && oldFriends?.friends.length) {
            for (const id of oldFriends.friends) {
                if (friends.friends.includes(id)) continue;

                const user = await UserUtils.getUser(id).catch(() => void 0);
                if (switched()) return;
                notify(
                    `You are no longer friends with ${user ? getUniqueUsername(user) : knownName(id, oldFriends.names)}.`,
                    user?.getAvatarURL(undefined, undefined, false),
                    () => openUserProfile(id),
                    who
                );
            }
        }

        if (settings.store.friendRequestCancels && oldFriends?.requests?.length) {
            for (const id of oldFriends.requests) {
                if (
                    friends.requests.includes(id) ||
                    [RelationshipType.FRIEND, RelationshipType.BLOCKED, RelationshipType.OUTGOING_REQUEST].includes(RelationshipStore.getRelationshipType(id))
                ) continue;

                const user = await UserUtils.getUser(id).catch(() => void 0);
                if (switched()) return;
                notify(
                    `Friend request from ${user ? getUniqueUsername(user) : knownName(id, oldFriends.names)} has been revoked.`,
                    user?.getAvatarURL(undefined, undefined, false),
                    () => openUserProfile(id),
                    who
                );
            }
        }
    }
}

// Cinder: Discord can send some of the groups only after CONNECTION_OPEN (READY_SUPPLEMENTAL), so they are compared then.
// In between nothing is compared or saved: a group that is still to come would count as lost.
let groupsComing = false;
export const setGroupsComing = (coming: boolean) => { groupsComing = coming; };
export const syncNewGroup = async () => { if (!groupsComing) await syncGroups(); };

export async function syncAndCheckGroups() {
    if (groupsComing) return;
    const who = noticeAccountNow();
    const me = UserStore.getCurrentUser()?.id;
    if (!me) return;

    const oldGroups = await DataStore.get<Map<string, SimpleGroupChannel>>(groupsKey());
    if (UserStore.getCurrentUser()?.id !== me) return;   // another account, which has a check of its own
    await syncGroups();

    if (!settings.store.offlineRemovals || !settings.store.groups) return;
    for (const [id, group] of oldGroups ?? []) {
        if (!groups.has(id))
            notify(`You are no longer in the group ${group.name}.`, group.iconURL, undefined, who);
    }
}

// Cinder: who is the account it is about, taken before anything was waited for.
export function notify(text: string, icon?: string, onClick?: () => void, who?: string) {
    if (settings.store.notices)
        showNotice({
            message: text,
            color: NoticeColors.WARNING,
            forAccount: who
        } as any);

    showNotification({
        title: "Relationship Notifier",
        body: text,
        icon,
        onClick
    });
}

export function getGuild(id: string) {
    return guilds.get(id);
}

export function deleteGuild(id: string) {
    guilds.delete(id);
    syncGuilds();
}

// Cinder: the open server comes before Discord has said who you are, and until then there is no list to write (in all three).
// A server in an outage keeps the entry it had, after a start the saved one: at the sign-in Discord sends only its id. Without
// the entry a removal later on would not be told.
export async function syncGuilds() {
    const me = UserStore.getCurrentUser()?.id;
    if (!me) return;
    const notKnown = GuildAvailabilityStore.unavailableGuilds.some(id => !guilds.has(id));
    const saved = notKnown ? await DataStore.get<typeof guilds>(guildsKey()) : undefined;
    if (UserStore.getCurrentUser()?.id !== me) return;
    const unavailable = GuildAvailabilityStore.unavailableGuilds.map(id => guilds.get(id) ?? saved?.get(id));
    guilds.clear();

    for (const [id, { name, icon }] of Object.entries(GuildStore.getGuilds())) {
        if (name && GuildMemberStore.isMember(id, me))
            guilds.set(id, {
                id,
                name,
                iconURL: icon && `https://cdn.discordapp.com/icons/${id}/${icon}.png`
            });
    }
    for (const guild of unavailable) if (guild) guilds.set(guild.id, guild);
    await DataStore.set(guildsKey(), guilds);
}

export function getGroup(id: string) {
    return groups.get(id);
}

export function deleteGroup(id: string) {
    groups.delete(id);
    syncGroups();
}

export async function syncGroups() {
    if (!UserStore.getCurrentUser()) return;
    groups.clear();

    for (const { type, id, name, rawRecipients, icon } of ChannelStore.getSortedPrivateChannels()) {
        if (type === ChannelType.GROUP_DM)
            groups.set(id, {
                id,
                name: name || rawRecipients.map(r => r.username).join(", "),
                iconURL: icon && `https://cdn.discordapp.com/channel-icons/${id}/${icon}.png`
            });
    }

    await DataStore.set(groupsKey(), groups);
}

// previous: the names saved before, for whoever the store doesn't have now
export async function syncFriends(previous?: Record<string, string>) {
    if (!UserStore.getCurrentUser()) return;
    const before = { ...previous, ...friends.names };
    friends.friends = [];
    friends.requests = [];
    friends.names = {};

    const relationShips = RelationshipStore.getMutableRelationships();
    for (const [id, type] of relationShips) {
        switch (type) {
            case RelationshipType.FRIEND:
                friends.friends.push(id);
                break;
            case RelationshipType.INCOMING_REQUEST:
                friends.requests.push(id);
                break;
            default:
                continue;
        }
        const user = UserStore.getUser(id), name = user ? getUniqueUsername(user) : before[id];
        if (name) friends.names[id] = name;
    }

    await DataStore.set(friendsKey(), friends);
}
