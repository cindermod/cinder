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
 * dropping them here does both). Taking messages out of a full history page makes it shorter than
 * asked for, which Discord's client takes for the start of the channel; whether Phoenix does is not
 * known yet, so that case is logged ("filtered N from a full page") to tie it to a stop.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { RelationshipStore } from "@webpack/common";

const logger = new Logger("NoBlockedMessages");

// The page size Phoenix asked for (Discord's default is 50).
function limitOf(path: string) {
    const q = path.indexOf("?");
    const n = Number(new URLSearchParams(q < 0 ? "" : path.slice(q + 1)).get("limit"));
    return n > 0 ? n : 50;
}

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

    httpResponse: {
        "GET /channels/:id/messages"(body: any, req: { path: string; }) {
            if (!Array.isArray(body)) return;
            const kept = body.filter(m => !this.shouldIgnoreMessage(m));
            if (kept.length === body.length) return;
            if (body.length >= limitOf(req.path)) logger.info(`filtered ${body.length - kept.length} from a full page`);
            return kept;
        },
    },
});
