/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's CustomIdle (Devs.newwares), partial. Vencord patches Discord's idle
 * timer: a timeout of its own (0 never goes idle), and on coming back, a notice to go online.
 * Phoenix's idle timer is native: native.cpp puts this plugin's timeout into it instead of Phoenix's
 * fixed 10 minutes. That is on Windows, on the builds where Cinder's patcher finds the timer.
 * Everywhere else (Linux, macOS, a build where it isn't found) Phoenix keeps its 10 minutes and only
 * 0 has an effect, so only 0 and 10 are offered there.
 * With 0, should Phoenix go idle by itself anyway, the presence update it sends (status "idle" with
 * `since`/`afk` set, which a status you picked never has) goes out as online. Its `afk` stays as
 * Phoenix set it: Discord sends notifications to your phone while it is true. A status you picked
 * yourself (idle, do not disturb, invisible) is never changed.
 * Phoenix makes idle imply AFK, so a timeout shorter than the AFK timeout ("Push Notification
 * Inactive Timeout") also starts notifications on your phone at the idle time.
 * Not on Cinder: Vencord's "remain in idle" (Phoenix goes online by itself when you come back).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType } from "@utils/types";

// Absent where the native side is not built (macOS). A helper that is there but can't run (it
// throws) counts as not found: the plugin still loads, with Discord's 10 minutes.
const Native = VencordNative.pluginHelpers.CustomIdle as { timerFound?(): boolean; } | undefined;
const timerFound = (() => {
    try {
        return Native?.timerFound?.() === true;
    } catch {
        return false;
    }
})();

const settings = definePluginSettings({
    idleTimeout: {
        description: timerFound
            ? "Minutes before Discord goes idle. Zero means never. Times under one minute round up to one minute. Going idle starts notifications on your phone. Changes can take up to 10 minutes. Restart Discord to apply them now."
            : "Minutes before Discord goes idle (0: never). Other times don't work on this system or Discord version: Discord keeps its 10 minutes.",
        type: OptionType.SLIDER,
        // The buttons step between markers. Without the timer only the two listed options work.
        markers: timerFound ? [0, 1, 2, 3, ...makeRange(5, 60, 5)] : [0, 10],
        default: 10,
        stickToMarkers: !timerFound
    }
});

// Discord's client marks an automatic idle by `afk` and the time it started (`since`); a status the
// user picks goes out with neither.
const isAutoIdle = (p: any) => p?.status === "idle" && (p.afk === true || (typeof p.since === "number" && p.since > 0));

// The status you picked: the last one Phoenix sent that was not an automatic idle. Not known until
// it has sent one, so turning the plugin on never changes an idle you had picked before.
let chosen: string | undefined;

export function rewrite(p: any) {
    if (!p || typeof p.status !== "string") return undefined;
    if (!isAutoIdle(p)) { chosen = p.status; return undefined; }
    if (settings.store.idleTimeout !== 0 || chosen !== "online") return undefined;
    return { ...p, status: "online", since: 0 };
}

export default definePlugin({
    name: "CustomIdle",
    description: "Allows you to set the time before Discord goes idle (or disable auto-idle)",
    tags: ["Activity", "Customisation"],
    authors: [Devs.newwares],
    privacy: [
        { text: "Changes after how many minutes others see you as idle." },
    ],
    security: [],
    settings,

    start() { chosen = undefined; },

    gatewaySend: {
        IDENTIFY(d: any) {
            const p = rewrite(d?.presence);
            return p ? { ...d, presence: p } : undefined;
        },
        PRESENCE_UPDATE: rewrite,
    },
});
