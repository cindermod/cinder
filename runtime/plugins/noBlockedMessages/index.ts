/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoBlockedMessages (Devs.rushii, Devs.Samu, Devs.jamesbt365).
 * Blocked/ignored users' messages are taken out (Phoenix's own "N blocked messages" row, which it
 * shows for those loaded before the block, isn't hidden yet): from history loaded over HTTP (Vencord always hides them in chat), and as they
 * arrive with "ignoreMessages" (which in Vencord keeps them from the message and unread stores;
 * dropping them here does both). Taking messages out of a full history page would make it shorter
 * than asked for, which Discord's client takes for the start of the channel (or, for a page of newer
 * messages after a jump, for the present). So while you have blocked (or ignored) users, a page
 * before or after a message (or the newest page) is asked for at twice its size (up to Discord's
 * 100) and, filtered, given back at the size Phoenix asked for: the newest of a page before, the
 * oldest of a page after (the ones next to the message; pages are newest first). It is only short
 * at the real start (or end) of the channel, or when more than half of it was blocked (logged as
 * "filtered N from a full page"). Pages around a message are left at their size.
 * The bigger page is asked for through httpUrl (not on macOS: Cinder rewrites no URLs
 * there, so pages stay at their size and may come back short). The response handler here only
 * filters; Cinder itself cuts the page back to the limit Phoenix asked for (core/http.cpp), also
 * when this handler runs late or the plugin stopped mid-request.
 */

import { definePluginSettings, migratePluginSetting } from "@api/Settings";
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
// Whether the request hook doubles this page: an explicit limit under Discord's largest, not around
// a message (that window can't be widened on one side). Only a `limit` the request already has is
// raised, so a page without one is never doubled.
const doubles = (q: URLSearchParams) => {
    const limit = Number(q.get("limit"));
    return q.has("limit") && limit > 0 && limit < MAX_LIMIT && !q.has("around");
};
// The page size Phoenix asked for (Discord's default is 50).
function limitOf(path: string) {
    const n = Number(queryOf(path).get("limit"));
    return n > 0 ? n : 50;
}

migratePluginSetting("NoBlockedMessages", "ignoreBlockedMessages", "ignoreMessages");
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
    privacy: [],
    security: [],
    requires: ["gateway.rewrite"],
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

    // History pages at twice their size (see the top), when anyone's messages may be taken out.
    // Cinder cuts the answer back (core/http.cpp): the first items, or the last for a page `after`.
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

    // Blocked users' messages out. A page httpUrl doubled is cut back to the size Phoenix asked for
    // by Cinder itself (core/http.cpp, after this handler, or without it if it runs late), so this
    // only filters. req.path is what was sent (limit=100 for a doubled page), req.askedPath what
    // Phoenix asked for.
    httpResponse: {
        "GET /channels/:id/messages"(body: any, req: { path: string; askedPath?: string; }) {
            if (!Array.isArray(body)) return;
            const kept = body.filter(m => !this.shouldIgnoreMessage(m));
            if (kept.length === body.length) return;
            // A page that came back full (the size actually fetched) but, filtered, is shorter than
            // Phoenix asked for: more than half of a doubled page was blocked.
            if (body.length >= limitOf(req.path) && kept.length < limitOf(req.askedPath ?? req.path))
                logger.info(`filtered ${body.length - kept.length} from a full page`);
            return kept;
        },
    },
});
