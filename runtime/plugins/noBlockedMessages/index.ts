/*
 * Cinder port of Vencord's NoBlockedMessages (Devs.rushii, Devs.Samu, Devs.jamesbt365).
 * Phoenix has no "N blocked messages" collapse row to hide, so the plugin drops blocked/ignored
 * users' messages as they arrive. History loaded over HTTP is not filtered yet.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { RelationshipStore } from "@webpack/common";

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

    shouldIgnoreUser(userId: string) {
        try {
            return RelationshipStore.isBlocked(userId) || (settings.store.applyToIgnoredUsers && RelationshipStore.isIgnored(userId));
        } catch (e) {
            new Logger("NoBlockedMessages").error("Failed to check if user is blocked or ignored:", e);
            return false;
        }
    },

    gateway: {
        MESSAGE_CREATE(d) {
            if (settings.store.ignoreMessages && this.shouldIgnoreUser(d?.author?.id)) return null;
        },
    },
});
