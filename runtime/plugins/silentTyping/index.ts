/*
 * Cinder port of Vencord's SilentTyping (Devs.Ven, Devs.Rini, Devs.ImBanana).
 * Vencord replaces Discord's startTyping; on Phoenix the typing request itself is blocked
 * (POST /channels/:id/typing), so nobody sees you typing. The chat bar icon, the textarea
 * context menu entry and /silenttype have no place in Phoenix yet: toggle "isEnabled" in
 * Cinder Settings instead.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    showIcon: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Show an icon for toggling the plugin (not available on Phoenix yet)",
        restartNeeded: true,
    },
    contextMenu: {
        type: OptionType.BOOLEAN,
        description: "Add option to toggle the functionality in the chat input context menu (not available on Phoenix yet)",
        default: true
    },
    isEnabled: {
        type: OptionType.BOOLEAN,
        description: "Toggle functionality",
        default: true,
    },
    showTypingIn: {
        type: OptionType.STRING,
        description: "Comma-separated list of channel IDs to always show typing in",
        default: ""
    },
});

export default definePlugin({
    name: "SilentTyping",
    authors: [Devs.Ven, Devs.Rini, Devs.ImBanana],
    description: "Hide that you are typing",
    tags: ["Chat", "Privacy"],
    settings,

    httpBlock: {
        "POST /channels/:id/typing"({ path }) {
            const channelId = path.split("/")[2];
            return settings.store.isEnabled && !settings.store.showTypingIn.includes(channelId);
        },
    },
});
