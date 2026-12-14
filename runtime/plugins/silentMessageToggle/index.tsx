/*
 * Cinder port of Vencord's SilentMessageToggle (Devs.Nuckyz, Devs.CatNoir).
 *
 * Phoenix has no chat bar for Vencord's button, so the toggle is a message menu item ("Enable
 * Silent Message" / "Disable Silent Message") on any message of the channel you want to send in.
 * While it is on, messages you send there carry Discord's SUPPRESS_NOTIFICATIONS flag (1 << 12),
 * which is what Vencord's "@silent " prefix makes Discord's client send. Without "persistState"
 * the toggle only applies to the channel it was switched on in (Vencord's button resets when you
 * change channels); with it, it stays on everywhere until switched off.
 * Messages with attachments are uploaded through a request Cinder does not see yet, so they are
 * sent without the flag.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, showToast } from "@webpack/common";

const SUPPRESS_NOTIFICATIONS = 1 << 12;

let lastState = false;                  // persistState: on in every channel
let enabledIn: string | undefined;      // otherwise: the channel it was switched on in

const settings = definePluginSettings({
    persistState: {
        type: OptionType.BOOLEAN,
        description: "Whether to persist the state of the silent message toggle when changing channels",
        default: false,
        onChange(newValue: boolean) {
            if (newValue === false) lastState = false;
        }
    },
    autoDisable: {
        type: OptionType.BOOLEAN,
        description: "Automatically disable the silent message toggle again after sending one",
        default: true
    }
});

function isEnabled(channelId: string) {
    return settings.store.persistState ? lastState : enabledIn === channelId;
}

function setEnabledValue(channelId: string, value: boolean) {
    if (settings.store.persistState) lastState = value;
    enabledIn = value ? channelId : undefined;
}

export default definePlugin({
    name: "SilentMessageToggle",
    authors: [Devs.Nuckyz, Devs.CatNoir],
    description: "Adds a button to the chat bar to toggle sending a silent message.",
    tags: ["Chat", "Utility"],
    settings,

    stop() {
        lastState = false;
        enabledIn = undefined;
    },

    onBeforeMessageSend(channelId: string, _message: any, options: any) {
        if (!isEnabled(channelId)) return;
        if (settings.store.autoDisable) setEnabledValue(channelId, false);
        options.flags = (options.flags ?? 0) | SUPPRESS_NOTIFICATIONS;
    },

    contextMenus: {
        message(children, { message }) {
            const channelId = message?.channel_id;
            if (!channelId) return;
            const enabled = isEnabled(channelId);
            children.push(
                <Menu.MenuItem
                    id="vc-silent-msg-toggle"
                    label={enabled ? "Disable Silent Message" : "Enable Silent Message"}
                    icon={enabled ? "Bell" : "BellZ"}
                    action={() => {
                        setEnabledValue(channelId, !enabled);
                        showToast(enabled ? "Silent Message disabled" : "Silent Message enabled");
                    }}
                />
            );
        },
    },
});
