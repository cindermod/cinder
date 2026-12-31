/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's VoiceDownload (Devs.puv). The download button on the voice player
 * becomes a message menu item that opens the file in the browser, as Vencord does on desktop.
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

const IS_VOICE_MESSAGE = 1 << 13;

export default definePlugin({
    name: "VoiceDownload",
    description: "Choose Download Voice Message in the message menu to open the audio file in your browser.",
    authors: [Devs.puv],
    privacy: [],
    security: [],
    tags: ["Voice", "Media"],

    contextMenus: {
        message(children, { message }) {
            // A forwarded message holds its files, and says that it is a voice message, in its copy.
            const voice = [message, ...(message?.message_snapshots ?? []).map(s => s?.message)]
                .flatMap(m => (m?.attachments ?? []).filter(a => a.waveform || (m.flags & IS_VOICE_MESSAGE)))[0];
            if (!voice?.url) return;
            const group = findGroupChildrenByChildId("copy-link", children) ?? children;
            group.push(<Menu.MenuItem id="vc-voice-download" label="Download Voice Message" icon="Download" freshMessageAction action={() => open(voice.url, "_blank")} />);
        },
    },
});
