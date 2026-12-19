/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoBlockedMessages (Devs.rushii, Devs.Samu, Devs.jamesbt365).
 * Phoenix has no "N blocked messages" collapse row to hide, so blocked/ignored users' messages are
 * taken out instead: from history loaded over HTTP (Vencord always hides them in chat), and as they
 * arrive with "ignoreMessages" (which in Vencord keeps them from the message and unread stores;
 * dropping them here does both). Taking messages out of a full history page would make it shorter
 * than asked for, which Discord's client takes for the start of the channel. So while you have
 * blocked (or ignored) users, a page of older messages is asked for at twice its size (up to
 * Discord's 100) and, filtered, given back at the size Phoenix asked for, newest first: it is only
 * short at the real start of the channel, or when more than half of it was blocked (logged as
 * "filtered N from a full page"). Pages around or after a message are left at their size.
 * The bigger page is asked for through httpUrl (Windows only: Cinder rewrites no URLs on Linux or
 * macOS, where pages stay at their size and may come back short), and Cinder itself cuts the
 * response back to the limit Phoenix asked for, should the response handler here not run in time.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { RelationshipStore } from "@webpack/common";

const logger = new Logger("NoBlockedMessages");

const MAX_LIMIT = 100;   // Discord's largest page

function queryOf(path: string) {
    const q = path.indexOf("?");
    return new URLSearchParams(q < 0 ? "" : path.slice(q + 1));
}
// Whether the request hook doubles this page: an explicit limit under Discord's largest, backwards.
// (Only a `limit` the request already has is raised, so a page without one is never doubled.)
const doubles = (q: URLSearchParams) => {
    const limit = Number(q.get("limit"));
    return q.has("limit") && limit > 0 && limit < MAX_LIMIT && backwards(q);
};
// The page size Phoenix asked for (Discord's default is 50).
function limitOf(path: string) {
    const n = Number(queryOf(path).get("limit"));
    return n > 0 ? n : 50;
}
// A page that ends at the newest message or before one: newest first, so the newest `limit` of a
// bigger page are the page Phoenix asked for. (after/around pages are other windows: left alone.)
const backwards = (q: URLSearchParams | Record<string, string>) => {
    const get = (k: string) => q instanceof URLSearchParams ? q.get(k) : q[k];
    return get("after") == null && get("around") == null;
};

const settings = definePluginSettings({
    ignoreMessages: {
        description: "Completely ignores incoming messages from blocked and ignored (if enabled) users",
        type: OptionType.BOOLEAN,
        default: true,
    },
    applyToIgnoredUsers: {
        description: "Additionally apply to 'ignored' users",
        type: OptionType.BOOLEAN,
        default: true,
    },
});

export default definePlugin({
    name: "NoBlockedMessages",
    description: "Hides all blocked/ignored messages from chat completely",
    authors: [Devs.rushii, Devs.Samu, Devs.jamesbt365],
    settings,

    shouldIgnoreMessage(message: any) {
        return this.shouldIgnoreUser(message?.author?.id);
    },

    shouldIgnoreUser(userId: string) {
        try {
            return RelationshipStore.isBlocked(userId) || (settings.store.applyToIgnoredUsers && RelationshipStore.isIgnored(userId));
        } catch (e) {
            logger.error("Failed to check if user is blocked or ignored:", e);
            return false;
        }
    },

    gateway: {
        MESSAGE_CREATE(d) {
            if (settings.store.ignoreMessages && this.shouldIgnoreMessage(d)) return null;
        },
    },

    hasIgnoredUsers() {
        try {
            return RelationshipStore.getBlockedIDs().length > 0 || (settings.store.applyToIgnoredUsers && RelationshipStore.getIgnoredIDs().length > 0);
        } catch { return true; }
    },

    // Older history at twice its size (see the top), when anyone's messages may be taken out.
    httpUrl: {
        "GET /channels/:id/messages"(url: string) {
            const q = url.indexOf("?");
            if (q < 0) return;
            const query = new URLSearchParams(url.slice(q + 1));
            if (!doubles(query) || !this.hasIgnoredUsers()) return;
            query.set("limit", String(Math.min(MAX_LIMIT, Number(query.get("limit")) * 2)));
            return `${url.slice(0, q)}?${query}`;
        },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any, req: { path: string; }) {
            if (!Array.isArray(body)) return;
            const query = queryOf(req.path);   // what Phoenix asked for (req.path is its query)
            const limit = limitOf(req.path);
            // Only a page the request hook doubled comes back bigger than asked (Cinder also cuts
            // it back natively, should this handler not run in time); others are kept whole.
            const doubled = doubles(query);
            let kept = body.filter(m => !this.shouldIgnoreMessage(m));
            if (doubled && kept.length > limit) kept = kept.slice(0, limit);
            if (kept.length === body.length) return;
            // A full page (of the size actually fetched) that still came up short once filtered.
            const fetched = doubled ? Math.min(MAX_LIMIT, limit * 2) : limit;
            if (body.length >= fetched && kept.length < limit) logger.info(`filtered ${body.length - kept.length} from a full page`);
            return kept;
        },
    },
});
