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

import { accountCertain, accountGeneration, currentLogin, guildsComplete, loadingReady, privateChannelsComplete, relationshipsComplete } from "cinder/stores";

import settings from "./settings";
import { SimpleGroupChannel, SimpleGuild } from "./types";

export const GuildAvailabilityStore = findStoreLazy("GuildAvailabilityStore") as FluxStore & {
    totalGuilds: number;
    totalUnavailableGuilds: number;
    unavailableGuilds: string[];
    isUnavailable(guildId: string): boolean;
};

let guilds = new Map<string, SimpleGuild>();
let guildOwner: string | undefined;
let friendOwner: string | undefined;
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
export function knownName(id: string, saved: Record<string, string> | undefined = friendOwner === UserStore.getCurrentUser()?.id ? friends.names : undefined) {
    const user = UserStore.getUser(id);
    return user ? getUniqueUsername(user) : saved?.[id] ?? id;
}

const guildsKey = () => `relationship-notifier-guilds-${UserStore.getCurrentUser().id}`;
const groupsKey = () => `relationship-notifier-groups-${UserStore.getCurrentUser().id}`;
const friendsKey = () => `relationship-notifier-friends-${UserStore.getCurrentUser().id}`;

async function runMigrations() {
    DataStore.delMany(["relationship-notifier-guilds", "relationship-notifier-groups", "relationship-notifier-friends"]);
}

// A quick off and on is a new run, even if Discord has kept the same login.
let run = 0;
export const currentRun = () => run;
export function stopChecks() {
    run++;
    groupRound++;
}

export async function syncAndRunChecks() {
    const started = run;
    const who = noticeAccountNow();
    const login = currentLogin();
    await runMigrations();
    if (started !== run || login !== currentLogin() || !accountCertain() || UserStore.getCurrentUser() == null) return;
    // Cinder: another account can sign in while a name is looked up. The rest of the lists isn't about that one, which has a
    // check of its own.
    const me = UserStore.getCurrentUser().id;
    // After saving, a reconnect of this same account must still finish the old lookup.
    // The replacement check sees the new list and cannot recover that notification.
    const generation = accountGeneration();
    const switched = () => started !== run || generation !== accountGeneration() || !accountCertain() || UserStore.getCurrentUser()?.id !== me;

    const [oldGuilds, oldFriends] = await DataStore.getMany([
        guildsKey(),
        friendsKey()
    ]) as [Map<string, SimpleGuild> | undefined, SavedFriends | undefined];

    if (switched() || login !== currentLogin()) return;
    const serversReady = guildsComplete();
    const friendsReady = relationshipsComplete();
    await Promise.all([syncGuilds(oldGuilds), syncFriends(oldFriends?.names)]);
    if (switched()) return;

    if (settings.store.offlineRemovals) {
        if (serversReady && settings.store.servers && oldGuilds?.size) {
            for (const [id, guild] of oldGuilds) {
                if (!guilds.has(id) && !GuildAvailabilityStore.isUnavailable(id))
                    notify(`You are no longer in the server ${guild.name}.`, guild.iconURL, undefined, who);
            }
        }

        if (friendsReady && settings.store.friends && oldFriends?.friends.length) {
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

        if (friendsReady && settings.store.friendRequestCancels && oldFriends?.requests?.length) {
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
// Keep the names for live events, but never replace the saved list with just the first part.
let groupsComing = false;
let groupOwner: string | undefined;
let groupRound = 0;
export const setGroupsComing = (coming: boolean) => {
    groupsComing = coming;
    groupRound++;
    readGroups();
};
export const syncNewGroup = syncGroups;

export async function syncAndCheckGroups() {
    if (groupsComing || !privateChannelsComplete()) return;
    const who = noticeAccountNow();
    const me = UserStore.getCurrentUser()?.id;
    if (!me) return;

    const round = groupRound;
    const login = currentLogin();
    const current = () => round === groupRound && login === currentLogin() && privateChannelsComplete() && UserStore.getCurrentUser()?.id === me;
    const oldGroups = await DataStore.get<Map<string, SimpleGroupChannel>>(groupsKey());
    if (!current()) return;
    await syncGroups();
    if (!current()) return;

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
    if (accountCertain() && guildOwner === UserStore.getCurrentUser()?.id) return guilds.get(id);
}

export function deleteGuild(id: string) {
    if (!accountCertain() || !UserStore.getCurrentUser()) return;
    if (guildOwner === UserStore.getCurrentUser().id) guilds.delete(id);
    if (!guildsComplete()) {
        // A live deletion settles just this id. Preserve all unseen servers.
        void DataStore.update<Map<string, SimpleGuild>>(guildsKey(), saved => {
            saved?.delete(id);
            return saved ?? new Map();
        });
        return;
    }
    void syncGuilds();
}

// Keep the saved name through an outage or a READY that lists the guild
// without our member record. A different account must supply its own list.
export async function syncGuilds(previous?: Map<string, SimpleGuild>) {
    const me = UserStore.getCurrentUser()?.id;
    if (!me || !accountCertain() || loadingReady()) return;
    const saved = previous ?? (guildOwner === me ? guilds : undefined);
    const complete = guildsComplete();
    const next = new Map<string, SimpleGuild>(complete ? undefined : saved);
    for (const [id, { name, icon }] of Object.entries(GuildStore.getGuilds())) {
        const known = saved?.get(id);
        if (name && GuildMemberStore.isMember(id, me))
            next.set(id, {
                id,
                name,
                iconURL: icon && `https://cdn.discordapp.com/icons/${id}/${icon}.png`
            });
        else if (known) next.set(id, known);
    }
    for (const id of GuildAvailabilityStore.unavailableGuilds) {
        const known = saved?.get(id);
        if (known) next.set(id, known);
    }
    guilds = next;
    guildOwner = me;
    if (complete) await DataStore.set(guildsKey(), guilds);
}

export function getGroup(id: string) {
    if (accountCertain() && groupOwner === UserStore.getCurrentUser()?.id) return groups.get(id);
}

export function deleteGroup(id: string) {
    groups.delete(id);
    if (groupsComing || !privateChannelsComplete()) {
        // This removal was already handled. Leave the other saved groups alone
        // until we can compare them with the complete list.
        if (accountCertain() && UserStore.getCurrentUser()) void DataStore.update<Map<string, SimpleGroupChannel>>(groupsKey(), saved => {
            saved?.delete(id);
            return saved ?? new Map();
        });
        return;
    }
    void syncGroups();
}

function readGroups() {
    groups.clear();
    groupOwner = UserStore.getCurrentUser()?.id;
    if (!groupOwner) return;

    for (const { type, id, name, rawRecipients, icon } of ChannelStore.getSortedPrivateChannels()) {
        if (type === ChannelType.GROUP_DM)
            groups.set(id, {
                id,
                name: name || rawRecipients.map(r => r.username).join(", "),
                iconURL: icon && `https://cdn.discordapp.com/channel-icons/${id}/${icon}.png`
            });
    }
}

export async function syncGroups() {
    readGroups();
    if (!groupOwner || groupsComing || !privateChannelsComplete()) return;
    await DataStore.set(groupsKey(), groups);
}

// previous: the names saved before, for whoever the store doesn't have now
export async function syncFriends(previous?: Record<string, string>, removed?: string) {
    const me = UserStore.getCurrentUser()?.id;
    if (!me || !accountCertain()) return;
    if (!relationshipsComplete()) {
        if (removed) await DataStore.update<SavedFriends>(friendsKey(), saved => {
            if (!saved) return { friends: [], requests: [] };
            saved.friends = saved.friends.filter(id => id !== removed);
            saved.requests = (saved.requests ?? []).filter(id => id !== removed);
            if (saved.names) delete saved.names[removed];
            return saved;
        });
        return;
    }
    const before = { ...previous, ...(friendOwner === me ? friends.names : {}) };
    friendOwner = me;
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
