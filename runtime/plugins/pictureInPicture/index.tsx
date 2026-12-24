/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's PictureInPicture (Devs.Lumap).
 *
 * Vencord adds a button next to a video's Download button that pops the video out into the
 * browser's picture-in-picture window (with a "loop" setting). Phoenix has no such window, but it
 * has its own floating media player behind an experiment (`2026-11-media-picture-in-picture`):
 * a playing video or voice message keeps playing in a card when you switch channels or scroll it
 * offscreen; the card can be dragged, moved to a corner, jumped back to its message or closed, and
 * Settings > Appearance > Messages gets a toggle for it ("Sticky media playback", off by default). While this plugin is on, Cinder answers that experiment as
 * on (core/experiments.cpp; this plugin's native.cpp). Nothing is saved to your account by the
 * plugin itself. No button and no "loop": the player is Phoenix's. Windows and Linux for now.
 */

import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const Native = VencordNative.pluginHelpers.PictureInPicture as {
    status(): { available: boolean; };
};

export const statusText = (available: boolean) => available
    ? "Phoenix's floating player is available while this plugin is on. Turn on \"Sticky media playback\" too, in Discord's Settings > Appearance > Messages: it is off by default."
    : "Not available on this build: Cinder couldn't find Phoenix's experiment check here, so nothing changes.";

function Status() {
    return <Paragraph>{statusText(Native.status?.()?.available === true)}</Paragraph>;
}

const settings = definePluginSettings({
    status: {
        type: OptionType.COMPONENT,
        description: "",
        component: Status,
    },
});

export default definePlugin({
    name: "PictureInPicture",
    description: "Keeps videos and voice messages playing in Discord's own floating player when you switch channels or scroll away (Vencord's adds a pop-out button instead). Windows and Linux.",
    tags: ["Media", "Utility"],
    authors: [Devs.Lumap],
    privacy: [],
    security: [],
    settings,
});
