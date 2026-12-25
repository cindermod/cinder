/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord's SpotifyControls. The player is drawn above Phoenix's account panel (Cinder's
// "accountpanel-above" slot, where Vencord's PanelWrapper puts it); the state and commands go to
// Spotify's Web API with your Spotify connection (SpotifyStore.ts). "Show controls on hover" uses
// the player's onMouseEnter / onMouseLeave (Vencord does it with CSS :hover). Phoenix limit: its
// menus have no slider row, so the cover menu's volume slider is "Volume: N" with Lower / Raise
// items a tenth apart.

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";

import { Player } from "./PlayerComponent";
import { SpotifyStore } from "./SpotifyStore";

export const settings = definePluginSettings({
    hoverControls: {
        description: "Show controls on hover",
        type: OptionType.BOOLEAN,
        default: false,
    },
    useSpotifyUris: {
        type: OptionType.BOOLEAN,
        description: "Open Spotify URIs instead of Spotify URLs. Will only work if you have Spotify installed and might not work on all platforms",
        default: false
    },
    previousButtonRestartsTrack: {
        type: OptionType.BOOLEAN,
        description: "Restart currently playing track when pressing the previous button if playtime is >3s",
        default: true
    }
});

const render = () => (
    <ErrorBoundary noop>
        <Player />
    </ErrorBoundary>
);

export default definePlugin({
    name: "SpotifyControls",
    description: "Adds a Spotify player above the account panel",
    tags: ["Media", "Activity"],
    authors: [Devs.Ven, Devs.afn, Devs.KraXen72, Devs.Av32000, Devs.nin0dev],
    requires: ["signin", "slot.account"],
    uses: ["image.paint", "menu.element"],
    privacy: [
        { text: "Uses your Spotify connection in Discord to ask Spotify what you play and to control it.",
          contacts: ["api.spotify.com"] },
    ],
    security: [],
    settings,

    start() {
        SpotifyStore.start();
        addSlotRenderer("accountpanel-above", render);
    },
    stop() {
        removeSlotRenderer("accountpanel-above", render);
        SpotifyStore.stop();
    },

    flux: {
        READY() { SpotifyStore.accountChanged(); },
    },
});
