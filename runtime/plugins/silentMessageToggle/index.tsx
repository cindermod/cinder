/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's SilentMessageToggle (Devs.Nuckyz, Devs.CatNoir).
 *
 * Vencord's button in the chat bar (@api/ChatButtons). While it is on, messages you send in that
 * channel carry Discord's SUPPRESS_NOTIFICATIONS flag (1 << 12),
 * which is what Vencord's "@silent " prefix makes Discord's client send. Without "persistState"
 * the toggle only applies to the channel it was switched on in (Vencord's button resets when you
 * change channels); with it, it stays on everywhere until switched off.
 * Messages with attachments are uploaded through a request Cinder does not see yet, so they are
 * sent without the flag.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { SelectedChannelStore } from "@webpack/common";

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

function SilentMessageDisabledIcon() {
    return (
        <SilentMessageIcon>
            <mask id="vc-silent-msg-mask">
                <path fill="#fff" d="M0 0h24v24H0Z" />
                <path stroke="#000" strokeWidth="5.99068" d="M0 24 24 0" />
            </mask>
            <path fill="#f23f43" d="m21.178 1.70703 1.414 1.414L4.12103 21.593l-1.414-1.415L21.178 1.70703Z" />
        </SilentMessageIcon>
    );
}

const SilentMessageIcon: IconComponent = ({ height = 20, width = 20, className, children }) => {
    return (
        <svg
            width={width}
            height={height}
            viewBox="0 0 24 24"
            className={className}
            style={{ scale: "1.2" }}
            color="currentColor"
        >
            <path fill="currentColor" mask="url(#vc-silent-msg-mask)" d="M18 10.7101C15.1085 9.84957 13 7.17102 13 4c0-.30736.0198-.6101.0582-.907C12.7147 3.03189 12.3611 3 12 3 8.686 3 6 5.686 6 9v5c0 1.657-1.344 3-3 3v1h18v-1c-1.656 0-3-1.343-3-3v-3.2899ZM8.55493 19c.693 1.19 1.96897 2 3.44497 2s2.752-.81 3.445-2H8.55493ZM18.2624 5.50209 21 2.5V1h-4.9651v1.49791h2.4411L16 5.61088V7h5V5.50209h-2.7376Z" />
            {children}
        </svg>
    );
};

// Vencord's button keeps its state in the component; Cinder keeps it per channel (enabledIn).
const SilentMessageToggle: ChatBarButtonFactory = ({ isMainChat }) => {
    const channelId = SelectedChannelStore.getChannelId();
    if (!isMainChat || !channelId) return null;
    const enabled = isEnabled(channelId);

    return (
        <ChatBarButton
            tooltip={enabled ? "Disable Silent Message" : "Enable Silent Message"}
            onClick={() => setEnabledValue(channelId, !enabled)}
        >
            {enabled ? <SilentMessageIcon /> : <SilentMessageDisabledIcon />}
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "SilentMessageToggle",
    authors: [Devs.Nuckyz, Devs.CatNoir],
    privacy: [],
    security: [],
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

    chatBarButton: {
        icon: SilentMessageIcon,
        render: SilentMessageToggle
    },
});
