/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's UserMessagesPronouns (Devs.Tyman, TheKodeToad, Ven, Elvyra).
 * A message's author's pronouns after the time in its header, as Vencord shows them, from the
 * profiles Discord has fetched (see profiles.ts): the server profile's for the message's server,
 * else the user profile's. On Phoenix the header text is "2:41 PM  ·  he/him": Cinder's separator
 * takes the place of Vencord's "• ", and there is no "Pronouns" tooltip (header text only). Vencord
 * shows them next to the name in compact mode; Phoenix has one place for header text.
 */

import { migratePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { UserStore } from "@webpack/common";
import { requestTracker } from "cinder/accounts";
import { accountCertain } from "cinder/stores";

import { clearProfiles, profileFetched, profileSaved } from "./profiles";
import { settings } from "./settings";
import { useFormattedPronouns } from "./utils";

const AUTO_MODERATION_ACTION = 24;
let readyUser: string | undefined;
// An answer can come after another account signed in: it isn't about that one.
const requests = requestTracker();
const sent = (_body: any, { path }: { path: string; }) => { requests.sent(path); };
const counts = ({ path, status }: { path: string; status: number; }) => requests.answered(path) && accountCertain() && status === 200;

function shouldShow(message: any): boolean {
    if (message.author.bot || message.author.system || message.type === AUTO_MODERATION_ACTION)
        return false;
    if (!settings.store.showSelf && message.author.id === UserStore.getCurrentUser()?.id)
        return false;

    return true;
}

migratePluginSettings("UserMessagesPronouns", "PronounDB");
export default definePlugin({
    name: "UserMessagesPronouns",
    authors: [Devs.Tyman, Devs.TheKodeToad, Devs.Ven, Devs.Elvyra],
    requires: ["text.messageHeader"],
    privacy: [],
    security: [],
    description: "Adds pronouns to chat user messages",
    tags: ["Chat", "Appearance"],
    settings,

    renderMessageDecoration({ message, channel }: { message: any; channel?: { guild_id?: string | null; }; }) {
        if (!shouldShow(message)) return null;
        return useFormattedPronouns(message.author.id, message.guild_id ?? channel?.guild_id) || null;
    },

    httpRequest: {
        "GET /users/:id/profile": sent,
        "PATCH /users/@me/profile": sent,
        "PATCH /guilds/:id/profile/@me": sent,
    },

    httpResponse: {
        "GET /users/:id/profile"(body: any, answer: { status: number; path: string; }) {
            if (counts(answer)) profileFetched(body);
        },
        "PATCH /users/@me/profile"(body: any, answer: { status: number; path: string; }) {
            const me = UserStore.getCurrentUser()?.id;
            if (counts(answer) && me) profileSaved(me, null, body);
        },
        "PATCH /guilds/:id/profile/@me"(body: any, answer: { status: number; path: string; }) {
            const me = UserStore.getCurrentUser()?.id;
            const guildId = body?.guild_id ?? /\/guilds\/(\d+)\//.exec(answer.path)?.[1];
            if (counts(answer) && me && guildId) profileSaved(me, guildId, body);
        },
    },

    flux: {
        LOGOUT() { clearProfiles(); },
        // A reconnect keeps them; another account does not.
        READY(e: any) {
            const id = e?.user?.id ?? UserStore.getCurrentUser()?.id;
            if (readyUser !== undefined && id !== readyUser) clearProfiles();
            readyUser = id;
        },
    },

    start() { readyUser = UserStore.getCurrentUser()?.id; },
    stop() { clearProfiles(); },
});
