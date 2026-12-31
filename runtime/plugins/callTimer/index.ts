/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's CallTimer (Devs.Ven).
 *
 * What it does on Phoenix: how long you have been in the call, after the voice panel's "Voice
 * Connected" line; the join time comes from Cinder's stores (VOICE_STATE_UPDATE).
 * The drawing happens in Phoenix's native UI, so that work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 *
 * Vencord also shows "In voice for <time>" in the card you get when hovering over someone in a voice
 * channel. Cinder can't draw in Phoenix's card, so the line is in the user's right-click menu,
 * greyed out, with the time as it was when the menu opened. For people whose join this client didn't
 * see (they were there before Discord started or connected again), it is there only if Discord says
 * when they joined.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, VoiceStateStore } from "@webpack/common";

const settings = definePluginSettings({
    format: {
        type: OptionType.SELECT,
        description: "The timer format",
        options: [
            { label: "30d 23:00:42", value: "stopwatch", default: true },
            { label: "30d 23h 00m 42s", value: "human" },
        ],
    },
    showInHoverCard: {
        type: OptionType.BOOLEAN,
        displayName: "Show In User Menu",
        description: "Show how long a user has been connected when right-clicking them while they are in a voice channel",
        default: true,
    },
});

// Vencord's formatDuration (@utils/text), as native.cpp has it too.
export function formatDuration(ms: number, human = false) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(total / 86400), hours = Math.floor(total / 3600) % 24, minutes = Math.floor(total / 60) % 60, seconds = total % 60;
    const showDays = days > 0, showHours = showDays || hours > 0, showMinutes = showHours || minutes > 0 || !human;
    const parts: string[] = [];
    const add = (n: number, unit: string) => parts.push(human ? `${n}${unit}` : String(n).padStart(2, "0"));
    if (showHours) add(hours, "h");
    if (showMinutes) add(minutes, "m");
    add(seconds, "s");
    return (showDays ? `${days}d ` : "") + parts.join(human ? " " : ":");
}

export default definePlugin({
    name: "CallTimer",
    description: "Adds a timer to vcs",
    authors: [Devs.Ven],
    privacy: [],
    security: [],
    settings,

    contextMenus: {
        "user-context"(children, { user }: { user?: { id: string; }; }) {
            if (!settings.store.showInHoverCard || !user) return;
            const connectedAt = VoiceStateStore.getVoiceStateForUser(user.id)?.connectedAt;
            if (!connectedAt) return;
            const time = formatDuration(Math.round(Date.now() - connectedAt * 1000), settings.store.format === "human");
            children.push(Menu.MenuItem({ id: "vc-call-timer", label: `In voice for ${time}`, icon: "Clock", disabled: true }));
        }
    },

    // For hosts that read choices (phones).
    choices: { "calls.timer": () => settings.store.format },
});
