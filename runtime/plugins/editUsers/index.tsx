/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's EditUsers (Devs.Ven), in part: a name and pronouns of your own for a user,
 * seen only by you. "Edit User" is in the user's menu, as on Vencord.
 *
 * The name shows above the user's messages (messageAuthorName) and, where the host asks for it, above
 * replies. The member list, mentions and DMs keep Discord's name: Vencord changes the name in
 * Discord's stores, which Phoenix has no such place for. The pronouns go into the profile Discord
 * fetches, so a profile that is already loaded shows them once it is fetched again. Your own profile
 * keeps its pronouns: Discord's profile editor starts from them. So while it isn't known whose login
 * this is (from a login or logout until READY), no profile is changed.
 *
 * Not ported: colours, avatars, banners, decorations, effects, nameplates, frames and tags.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu, UserStore } from "@webpack/common";

import { getName, getUserOverride, hasFlag, OverrideFlags, settings } from "./data";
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

let ownId: string | undefined;   // of the account that is logged in; undefined: not known (yet)

export default definePlugin({
    name: "EditUsers",
    description: "Customize how users appear in your Discord client.",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Ven],
    settings,

    start() { ownId = UserStore.getCurrentUser()?.id; },

    flux: {
        READY(e: any) { ownId = e?.user?.id; },
        LOGOUT() { ownId = undefined; },
    },

    // Another account may be next.
    gatewaySend: {
        IDENTIFY() { ownId = undefined; },
    },
    httpRequest: {
        "POST /auth/logout"() { ownId = undefined; },
    },

    contextMenus: {
        "user-context"(children, { user }) {
            if (!user?.id) return;
            children.push(<Menu.MenuItem id="vc-edit-user" label="Edit User" icon="Pencil" action={() => openUserEditModal(user)} />);
        },
    },

    messageAuthorName(message: any, name: string) {
        // A webhook has an id of its own and a new name with each message.
        if (message?.webhook_id) return;
        return nameFor(message?.author, name);
    },

    messageReplyName(answered: any, name: string) {
        return nameFor(answered?.author, name);
    },

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status }: { status: number; }) {
            const id = body?.user?.id;
            if (status !== 200 || !id || !ownId || id === ownId) return;
            const { pronouns } = getUserOverride(id);
            if (!pronouns || !body.user_profile) return;
            const out = { ...body, user_profile: { ...body.user_profile, pronouns } };
            if (body.guild_member_profile) out.guild_member_profile = { ...body.guild_member_profile, pronouns };
            return out;
        },
    },
});
