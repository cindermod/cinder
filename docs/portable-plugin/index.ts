import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

const settings = definePluginSettings({
    addPrefix: {
        type: OptionType.BOOLEAN,
        description: "Add a prefix to outgoing messages in all channels",
        default: false,
    },
    label: {
        type: OptionType.SELECT,
        description: "Label to put before the message",
        options: [
            { label: "Note", value: "Note", default: true },
            { label: "Question", value: "Question" },
        ],
    },
});

export default definePlugin({
    name: "DraftPrefix",
    description: "Add a short label to a message when you send it.",
    authors: [{ name: "Your name" }],
    requires: ["message.send"],
    readsMessages: true,   // it looks at what you type; without this a phone gives it no text
    settings,

    onBeforeMessageSend(_channelId, message) {
        if (!settings.store.addPrefix || !message.content?.trim()) return;
        const prefix = "[" + settings.store.label + "] ";
        if (!message.content.startsWith(prefix)) message.content = prefix + message.content;
    },

    // Where message menus are unavailable, the same switch works in plugin settings.
    contextMenus: {
        message(children) {
            children.push(Menu.MenuItem({
                id: "draft-prefix-toggle",
                label: settings.store.addPrefix ? "Turn off draft prefix" : "Turn on draft prefix",
                action() {
                    settings.store.addPrefix = !settings.store.addPrefix;
                },
            }));
        },
    },
});
