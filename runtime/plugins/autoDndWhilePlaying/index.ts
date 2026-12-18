/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord changes your status setting when Discord's game detection reports a running game
// (RUNNING_GAMES_CHANGE) and puts it back when it stops. Phoenix has no such event or setting for
// plugins, so the presence Phoenix sends is changed instead: while it carries a "Playing" activity
// (type 0), the status goes out as the one chosen here, and the next presence without one goes out
// as sent, which puts the old status back. Others see it; Phoenix's own status menu does not change.
// Invisible is never changed, as in Vencord. Only the "Playing" activity Phoenix itself sends
// counts: plugins change the presence in folder order, so this one sees it before CustomRPC adds its
// own (Vencord too only reacts to detected games, not to rich presence).

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    statusToSet: {
        type: OptionType.SELECT,
        description: "Status to set while playing a game",
        options: [
            { label: "Online", value: "online" },
            { label: "Idle", value: "idle" },
            { label: "Do Not Disturb", value: "dnd", default: true },
            { label: "Invisible", value: "invisible" },
        ]
    }
});

const PLAYING = 0;

export function rewrite(p: any) {
    if (!p || typeof p.status !== "string" || p.status === "invisible") return undefined;
    if (!Array.isArray(p.activities) || !p.activities.some((a: any) => a?.type === PLAYING)) return undefined;
    const status = settings.store.statusToSet ?? "dnd";
    if (p.status === status) return undefined;
    return { ...p, status, since: 0, afk: false };
}

export default definePlugin({
    name: "AutoDNDWhilePlaying",
    description: "Automatically updates your online status (online, idle, dnd) when launching games",
    tags: ["Activity", "Utility"],
    authors: [Devs.thororen],
    settings,

    gatewaySend: {
        IDENTIFY(d: any) {
            const p = rewrite(d?.presence);
            return p ? { ...d, presence: p } : undefined;
        },
        PRESENCE_UPDATE: rewrite,
    },
});
