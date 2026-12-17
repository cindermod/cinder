/*
 * Cinder's MessageLogger (after Vencord's MessageLogger): temporarily logs deleted and edited
 * messages. Deleted messages stay in chat marked in red, edits keep their earlier text under the
 * message, and both can be written to msglog.jsonl.
 *
 * Logging happens on Phoenix's gateway task and in its message painting, so it is native
 * (logger.cpp, render.cpp, run by core while the plugin is enabled). The context menus are
 * Vencord's, here: the message menu ("Toggle Deleted Highlight", "Clear Message History") and the
 * channel menu's "Clear Message Log". Their actions call native.cpp through
 * VencordNative.pluginHelpers, as a Vencord plugin calls its native.ts.
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

const Native = VencordNative.pluginHelpers.MessageLogger as {
    toggleHighlight(messageId: string): boolean;
    clearHistory(messageId: string): boolean;
    historyIds(channelId: string): string[];
    ownDelete(messageId: string): void;
    remember(messages: any[]): void;
};

const settings = definePluginSettings({
    showDeleted: {
        type: OptionType.BOOLEAN,
        description: "Whether to keep deleted messages in chat, marked as deleted",
        default: true,
    },
    showEdits: {
        type: OptionType.BOOLEAN,
        description: "Whether to display edit history as part of message content",
        default: true,
    },
    ignoreBots: {
        type: OptionType.BOOLEAN,
        description: "Whether to ignore messages by bots",
        default: true,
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

// Same list and ids as Vencord: a deleted message cannot be edited, replied to, pinned...
const buttonsToRemove = [
    "edit",
    "reply",
    "forward",
    "thread",
    "pin",
    "delete",
    "mark-unread",
    "apps",
    "bookmark",
    "reminder"
];

const REMOVE_HISTORY_ID = "ml-remove-history";
const TOGGLE_DELETE_STYLE_ID = "ml-toggle-style";

const patchMessageContextMenu: NavContextMenuPatchCallback = (children, { message }) => {
    const { deleted, id } = message;

    if (!deleted && !message.editHistory?.length) return;

    if (deleted) {
        for (const id of buttonsToRemove) {
            const group = findGroupChildrenByChildId(id, children);
            if (group) {
                const index = group.findIndex(c => c?.props?.id === id);
                group.splice(index, 1);
            }
        }

        children.push((
            <Menu.MenuItem
                id={TOGGLE_DELETE_STYLE_ID}
                key={TOGGLE_DELETE_STYLE_ID}
                label="Toggle Deleted Highlight"
                icon="Eye"
                action={() => Native.toggleHighlight(id)}
            />
        ));
    }

    children.push((
        <Menu.MenuItem
            id={REMOVE_HISTORY_ID}
            key={REMOVE_HISTORY_ID}
            label="Clear Message History"
            icon="Clock"
            color="danger"
            action={() => Native.clearHistory(id)}
        />
    ));
};

const patchChannelContextMenu: NavContextMenuPatchCallback = (children, { channel }) => {
    if (!channel?.id) return;
    const ids = Native.historyIds(channel.id);
    if (!ids.length) return;

    const group = findGroupChildrenByChildId("mark-channel-read", children) ?? children;
    group.push(
        <Menu.MenuItem
            id="vc-ml-clear-channel"
            label="Clear Message Log"
            icon="Clock"
            color="danger"
            action={() => {
                for (const id of Native.historyIds(channel.id)) Native.clearHistory(id);
            }}
        />
    );
};

export default definePlugin({
    name: "MessageLogger",
    description: "Temporarily logs deleted and edited messages",
    authors: [Devs.Cinder],
    enabledByDefault: true,
    settings,

    // Vencord keeps your own deleted messages too (unless ignoreSelf). Phoenix removes its copy as
    // soon as the delete request succeeds, so tell the native side to add it back.
    // Channel history Phoenix loads: cached too, so deleting or editing an older message is logged.
    httpResponse: {
        "GET /channels/:id/messages"(body: any, { status }: { status: number }) {
            if (status === 200 && Array.isArray(body)) Native.remember(body);
        },
    },

    httpRequest: {
        "DELETE /channels/:id/messages/:id"(_, { path }) {
            Native.ownDelete(path.split("?")[0].split("/").pop()!);
        },
    },

    contextMenus: {
        "message": patchMessageContextMenu,
        "channel-context": patchChannelContextMenu,
        "thread-context": patchChannelContextMenu,
        "user-context": patchChannelContextMenu,
        "gdm-context": patchChannelContextMenu
    },
});
