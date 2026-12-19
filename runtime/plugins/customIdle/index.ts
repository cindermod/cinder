/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's CustomIdle (Devs.newwares), partial. Vencord patches Discord's idle
 * timer: a timeout of its own (0 never goes idle), and on coming back, a notice to go online.
 * Phoenix's idle timer is native: native.cpp puts this plugin's timeout into Phoenix's idle timer
 * instead of its fixed 10 minutes. Phoenix makes idle imply AFK, so a timeout shorter than the AFK
 * timeout also starts push notifications to mobile at the idle time; a longer one leaves the AFK
 * timeout as it was. With 0 Phoenix never goes idle by the
 * timer, and should it go idle by itself anyway, the presence update it sends (status "idle" with
 * `since`/`afk` set, which a status you picked never has) goes out with the status you picked
 * instead (online), as if you had not left. A status you picked yourself (idle, do not disturb,
 * invisible) is never changed.
 * Not on Cinder: "remain in idle" (Phoenix goes online again by itself when you come back).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType } from "@utils/types";

const settings = definePluginSettings({
    idleTimeout: {
        description: "Minutes before Discord goes idle (0 to disable auto-idle)",
        type: OptionType.SLIDER,
        markers: makeRange(0, 60, 5),
        default: 10,
        stickToMarkers: false,
        restartNeeded: true
    },
    remainInIdle: {
        description: "When you come back to Discord, remain idle until you confirm you want to go online (not on Cinder)",
        type: OptionType.BOOLEAN,
        default: true
    }
});

// Discord's client marks an automatic idle by `afk` and the time it started (`since`); a status the
// user picks goes out with neither.
const isAutoIdle = (p: any) => p?.status === "idle" && (p.afk === true || (typeof p.since === "number" && p.since > 0));

// The status you picked: the last one Phoenix sent that was not an automatic idle.
let chosen = "online";

export function rewrite(p: any) {
    if (!p || typeof p.status !== "string") return undefined;
    if (!isAutoIdle(p)) { chosen = p.status; return undefined; }
    if (settings.store.idleTimeout !== 0 || chosen !== "online") return undefined;
    return { ...p, status: "online", since: 0, afk: false };
}

export default definePlugin({
    name: "CustomIdle",
    description: "Allows you to set the time before Discord goes idle (or disable auto-idle)",
    tags: ["Activity", "Customisation"],
    authors: [Devs.newwares],
    settings,

    gatewaySend: {
        IDENTIFY(d: any) {
            const p = rewrite(d?.presence);
            return p ? { ...d, presence: p } : undefined;
        },
        PRESENCE_UPDATE: rewrite,
    },

    getIdleTimeout() { // milliseconds, as Vencord's
        const { idleTimeout } = settings.store;
        return idleTimeout === 0 ? Infinity : idleTimeout * 60000;
    },
});
