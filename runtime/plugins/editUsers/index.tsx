/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's EditUsers (Devs.Ven), in part: a name, its colour and pronouns of your own for a user,
 * seen only by you. "Edit User" is in the user's menu and in a profile's "..." menu, as on Vencord.
 *
 * The name shows above the user's messages (messageAuthorName) and, where the host asks for it, above
 * replies, and in the member list and the list of private chats (listUserName, Windows only). Mentions and
 * other places keep Discord's name: Vencord changes the name in Discord's stores, which Phoenix has no such place for. The pronouns go into the profile Discord
 * fetches, so a profile that is already loaded shows them once it is fetched again. Your own profile
 * keeps its pronouns: Discord's profile editor starts from them. So while it isn't known whose login
 * this is (from a login, a resume or a logout until Discord has confirmed the next), no profile is changed.
 *
 * The name's colour is the one above messages and in the member list (Windows only). It wins over IrcColors', and Cinder
 * makes one that can't be read lighter or darker.
 *
 * Not ported: avatars, banners, decorations, effects, nameplates, frames and tags.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu, UserStore } from "@webpack/common";
import { currentLogin } from "cinder/stores";

import { getName, getNameColor, getUserOverride, hasFlag, OverrideFlags, settings } from "./data";
import { openUserEditModal } from "./modal";

// The name to show instead of `shown`, Discord's own: a nickname, the display name or the username.
function nameFor(author: any, shown: string): string | undefined {
    if (!author?.id || !settings.store.users?.[author.id]) return;
    const user = UserStore.getUser(author.id);
    const username = author.username ?? user?.username;
    const ownName = author.global_name ?? user?.globalName ?? user?.global_name ?? username;
    const nickname = shown !== ownName && shown !== username ? shown : undefined;
    return getName(author.id, nickname)
        ?? (hasFlag(getUserOverride(author.id).flags, OverrideFlags.DisableNicks) ? ownName : undefined);
}

function addEditUser(children: any[], { user }: any) {
    if (!user?.id) return;
    children.push(<Menu.MenuItem id="vc-edit-user" label="Edit User" icon="Pencil" freshNavAction action={() => openUserEditModal(user)} />);
}

export default definePlugin({
    name: "EditUsers",
    description: "Customize how users appear in your Discord client.",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Ven],
    privacy: [],
    security: [],
    uses: ["message.authorColor", "color.memberRow"],
    settings,

    contextMenus: {
        "user-context": addEditUser,
        "user-profile-actions": addEditUser,
    },

    messageAuthorName(message: any, name: string) {
        // A webhook has an id of its own and a new name with each message.
        if (message?.webhook_id) return;
        return nameFor(message?.author, name);
    },

    listUserName(user: any, name: string) {
        return nameFor(user, name);
    },

    userColor(kind: string, { userId, colored }: { userId?: string; colored?: boolean; }) {
        if (kind === "author" || kind === "memberList") return getNameColor(userId, colored);
    },
    getNameColor,   // for RoleColorEverywhere and TypingTweaks, as on Vencord
    // Nothing else painted is asked about.
    roleHeaderNames: () => [],

    messageReplyName(answered: any, name: string) {
        return nameFor(answered?.author, name);
    },

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status }: { status: number; }) {
            const id = body?.user?.id;
            const ownId = currentLogin()?.id;
            if (status !== 200 || !id || !ownId || id === ownId) return;
            const { pronouns } = getUserOverride(id);
            if (!pronouns || !body.user_profile) return;
            const out = { ...body, user_profile: { ...body.user_profile, pronouns } };
            if (body.guild_member_profile) out.guild_member_profile = { ...body.guild_member_profile, pronouns };
            return out;
        },
    },
});
