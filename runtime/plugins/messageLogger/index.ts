/*
 * Cinder's MessageLogger (after Vencord's MessageLogger): temporarily logs deleted and edited
 * messages. Deleted messages stay in chat marked in red, edits keep their earlier text under the
 * message, and both can be written to msglog.jsonl.
 *
 * The work happens on Phoenix's gateway task and in its message painting, so it is in this
 * plugin's native side (native.cpp, logger.cpp, render.cpp), which runs while the plugin is
 * enabled. Same message menu items as Vencord ("Toggle Deleted Highlight", "Clear Message
 * History") and the channel menu's "Clear Message Log".
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    showDeleted: {
        type: OptionType.BOOLEAN,
        description: "Whether to keep deleted messages in chat, marked as deleted",
        default: true,
    },
    showEdits: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the previous text under edited messages",
        default: true,
    },
    ignoreBots: {
        type: OptionType.BOOLEAN,
        description: "Whether to ignore messages by bots",
        default: false,
    },
    ignoreSelf: {
        type: OptionType.BOOLEAN,
        description: "Whether to ignore messages by yourself",
        default: false,
    },
    logToFile: {
        type: OptionType.BOOLEAN,
        description: "Whether to save deleted and edited messages to msglog.jsonl",
        default: true,
    },
});

export default definePlugin({
    name: "MessageLogger",
    description: "Temporarily logs deleted and edited messages",
    authors: [Devs.Cinder],
    enabledByDefault: true,
    settings,
});
