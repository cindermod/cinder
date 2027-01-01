/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ValidUser (Devs.Ven, Devs.Dolfies).
 *
 * Phoenix renders mentions natively, so there is no mention to hover. Instead, a message that
 * mentions users Cinder does not know (not in the message's mentions and never seen, e.g. a bot
 * message whose pings were suppressed, or a mention in an embed) gets a "Fix Unknown Mentions"
 * menu item. Clicking it loads those users (GET /users/:id, one at a time with a short pause, as
 * Vencord's queue does: cinder/lookups.js), shows who they are in a notification, and hands Phoenix the message again
 * with the loaded users in its mentions (a local MESSAGE_UPDATE, as Discord sends mentioned users),
 * so Phoenix can show their names. Vencord puts the users into Discord's user store instead; the
 * gateway's USER_UPDATE event is only for your own account, so Cinder does not send that.
 */

import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { accountCertain, currentLogin } from "cinder/stores";
import { ChannelStore, FluxDispatcher, Menu, MessageStore, RestAPI, UserStore } from "@webpack/common";

const logger = new Logger("ValidUser");
const MENTION = /<@!?(\d+)>/g;

function mentionedIds(msg: any) {
    const texts = [msg.content ?? ""];
    for (const e of Array.isArray(msg.embeds) ? msg.embeds : []) {
        texts.push(e.title ?? "", e.description ?? "", e.footer?.text ?? "", e.author?.name ?? "");
        for (const f of Array.isArray(e.fields) ? e.fields : []) texts.push(f.name ?? "", f.value ?? "");
    }
    const ids = new Set<string>();
    for (const t of texts) for (const m of String(t).matchAll(MENTION)) ids.add(m[1]);
    return [...ids];
}

// Mentioned users that are neither in the message's mentions nor known to Cinder.
function unknownMentions(msg: any) {
    const known = new Set((Array.isArray(msg.mentions) ? msg.mentions : []).map((u: any) => typeof u === "string" ? u : u?.id));
    return mentionedIds(msg).filter(id => !known.has(id) && !UserStore.getUser(id));
}

// What Discord said about somebody, until the next start: nobody is asked for twice, and a no stays a no.
const told = new Map<string, { user?: any; status?: number; }>();
let toldTo: string | undefined;

// Discord refuses /users/:id to Phoenix (403, code 40001). The profile is what Phoenix itself asks for, and it has the user too.
// Only ever after a click: many profile requests look like a scraper to Discord.
async function lookUp(id: string) {
    const { body } = await RestAPI.get({
        url: `/users/${id}/profile`,
        query: { with_mutual_guilds: false, with_mutual_friends_count: false },
        clicked: true,
    });
    return body?.user;
}

type Login = ReturnType<typeof currentLogin>;
const inFlight = new Map<string, { login: Login; }>();
let revision = 0;

function source(channelId: string, messageId: string) {
    if (MessageStore.getMessage(channelId, messageId)?.deleted) return;
    return MessageStore.getRawMessage(channelId, messageId);
}

async function fetchUsers(channelId: string, messageId: string, ids: string[], login: Login, version: number) {
    const key = `${channelId}/${messageId}`;
    if (!login || login !== currentLogin() || !accountCertain() || version !== revision || inFlight.get(key)?.login === login) return;
    const request = { login };
    inFlight.set(key, request);
    const current = () => inFlight.get(key) === request && login === currentLogin() && accountCertain();
    try {
        const me = UserStore.getCurrentUser()?.id;
        if (toldTo !== me) { told.clear(); toldTo = me; }
        let stopped = false;
        const users = new Map<string, any>(), missingIds = new Set<string>(), hiddenIds = new Set<string>(), failedIds = new Set<string>();
        for (const id of ids) {
            if (!current()) return;
            const msg = MessageStore.getMessage(channelId, messageId);
            if (!msg || msg.deleted) return;
            if (!unknownMentions(msg).includes(id)) continue;
            let answer = told.get(id);
            if (!answer && !stopped) {
                try {
                    const user = await lookUp(id);
                    answer = user?.id === id ? { user } : { status: 404 };
                } catch (error: any) {
                    if (!current()) return;
                    logger.warn("Could not load a user:", error);
                    if (error?.status === 403 || error?.status === 404) answer = { status: error.status };
                    // "Missing Access" (50001) is about this one person. After any other refusal nobody else is asked for.
                    stopped = error?.status !== 404 && error?.body?.code !== 50001;
                }
                if (!current()) return;
                if (answer) told.set(id, answer);
            }
            if (answer?.user) users.set(id, answer.user);
            else (answer?.status === 404 ? missingIds : answer?.status === 403 ? hiddenIds : failedIds).add(id);
        }

        // An edit may have removed some mentions or added the real user. Only
        // complete the lookups that are still wanted on the current message.
        const raw = current() && source(channelId, messageId);
        if (!raw) return;
        const wanted = unknownMentions(raw);
        const found = wanted.filter(id => users.has(id)).map(id => users.get(id));
        const missing = wanted.filter(id => missingIds.has(id));
        const hidden = wanted.filter(id => hiddenIds.has(id));
        const failed = wanted.filter(id => failedIds.has(id));
        if (!found.length && !missing.length && !hidden.length && !failed.length) return;

        // Hand Phoenix the message again with the loaded users in its mentions.
        if (found.length) {
            const added = found.map(u => ({
                id: u.id, username: u.username, global_name: u.global_name ?? u.globalName ?? null,
                discriminator: u.discriminator ?? "0", avatar: u.avatar ?? null, bot: !!u.bot,
                public_flags: u.public_flags ?? u.publicFlags ?? 0,
            }));
            const guildId = raw.guild_id ?? ChannelStore.getChannel(channelId)?.guild_id;
            FluxDispatcher.dispatch({
                type: "MESSAGE_UPDATE",
                message: { ...raw, ...(guildId ? { guild_id: guildId } : {}), mentions: [...(raw.mentions ?? []), ...added] },
            });
        }

        const lines = found.map(u => `@${u.username} (${u.global_name ?? u.globalName ?? u.username}) · ${u.id}`);
        if (missing.length) lines.push(`Unknown user: ${missing.join(", ")}`);
        if (hidden.length) lines.push(`Discord doesn't tell your account who this is: ${hidden.join(", ")}`);
        if (failed.length) lines.push(`Could not load (try again later): ${failed.join(", ")}`);
        showNotification({ title: "Mentioned users", body: lines.join("\n") });
    } finally {
        if (inFlight.get(key) === request) inFlight.delete(key);
    }
}

export default definePlugin({
    name: "ValidUser",
    description: "Choose Fix Unknown Mentions in the message menu to look up missing names.",
    tags: ["Chat", "Utility"],
    authors: [Devs.Ven, Devs.Dolfies],
    privacy: [],
    security: [],
    requires: ["gateway.inject"],
    searchTerms: ["MentionCacheFix"],

    stop() {
        revision++;
        inFlight.clear();
    },

    contextMenus: {
        message(children, { message }) {
            const login = currentLogin(), version = revision;
            if (!login || !accountCertain() || !message?.id || !message.channel_id) return;
            const msg = source(message.channel_id, message.id);
            if (!msg) return;
            const ids = unknownMentions(msg);
            if (!ids.length) return;
            children.push(
                <Menu.MenuItem
                    id="vc-validuser"
                    label={`Fix Unknown Mentions (${ids.length})`}
                    icon="TextUser"
                    freshMessageAction
                    action={() => fetchUsers(message.channel_id, message.id, ids, login, version)}
                />
            );
        },
    },
});
