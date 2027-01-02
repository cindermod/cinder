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
 * "Remain in idle": when you come back, Phoenix sends "online" by itself. That goes out as idle instead,
 * without `afk`, so your phone stops getting notifications, and a notice asks whether to go online.
 * Its button makes Phoenix send its status again at once (native.cpp, goOnline), which then goes out as it is. So does
 * switching the setting or the plugin off. Your own Discord may show you as online meanwhile. Only where the patcher finds what that needs, so not on Linux and macOS.
 */

import { removeNotices, showNotice } from "@api/Notices";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { onAccountsChange } from "cinder/accounts";
import { accountGeneration } from "cinder/stores";

// Absent where the native side is not built (macOS). A helper that is there but can't run (it
// throws) counts as not found: the plugin still loads, with Discord's 10 minutes.
const Native = VencordNative.pluginHelpers.CustomIdle as { timerFound?(): boolean; canRemain?(): boolean; goOnline?(): boolean; } | undefined;
const ask = (what: "timerFound" | "canRemain" | "goOnline") => {
    try {
        return Native?.[what]?.() === true;
    } catch {
        return false;
    }
};
const timerFound = ask("timerFound");
const canRemain = ask("canRemain");

const settings = definePluginSettings({
    idleTimeout: {
        description: timerFound
            ? "Minutes before Discord goes idle. Zero means never. Times under one minute round up to one minute. Going idle starts notifications on your phone. Changes can take up to 10 minutes. Restart Discord to apply them now."
            : "Minutes before Discord goes idle (0: never). Other times don't work on this system or Discord version: Discord keeps its 10 minutes.",
        type: OptionType.SLIDER,
        // Without the timer only the two listed options work.
        markers: timerFound ? [0, 1, 2, 3, ...makeRange(5, 60, 5)] : [0, 10],
        default: 10,
        stickToMarkers: !timerFound
    },
    ...(canRemain ? {
        remainInIdle: {
            description: "When you come back to Discord, remain idle until you confirm you want to go online",
            type: OptionType.BOOLEAN,
            default: true,
            onChange: (on: boolean) => { if (!on) release(); }
        }
    } : {})
});

// Discord's client marks an automatic idle by `afk` and the time it started (`since`); a status the
// user picks goes out with neither.
const isAutoIdle = (p: any) => p?.status === "idle" && (p.afk === true || (typeof p.since === "number" && p.since > 0));

// The status you picked: the last one Phoenix sent that was not an automatic idle. Not known until
// it has sent one, so turning the plugin on never changes an idle you had picked before. Signing in says
// "unknown" (Discord's server then takes the status you saved), which tells nothing about it.
let chosen: string | undefined;

// "Remain in idle". away: since when Phoenix is idle by itself (0: it isn't). held: you are back, and others still see you
// as idle since then (0: no).
let away = 0, held = 0;
let gen = 0, unlisten: (() => void) | undefined;

const isOurs = (n: any) => n?.id === "custom-idle-back";
function forget() {
    if (held) setTimeout(() => { if (!held) removeNotices(isOurs); }, 0);
    away = held = 0;
}
// Another account: what was held was the other one's, and so was the status picked. Signing in doesn't tell this one's.
function sameAccount() {
    if (gen === accountGeneration()) return;
    gen = accountGeneration();
    chosen = undefined;
    forget();
}
// Online again, for the others too. Nothing is held any more when Phoenix sends its status, so that goes out as it is:
// also when it is another one by then, or you are away again.
function release() {
    sameAccount();
    if (!held) return;
    forget();
    ask("goOnline");
}
// (later: this runs while Phoenix waits to send)
function askToGoOnline() {
    setTimeout(() => {
        if (!held) return;
        removeNotices(isOurs);
        showNotice({
            id: "custom-idle-back",
            message: "Welcome back! Others still see you as idle. Go online, or dismiss this to stay idle until you have been away again.",
            buttonText: "Go online",
            callback: release,
        });
    }, 0);
}

export function rewrite(p: any) {
    if (!p || typeof p.status !== "string") return undefined;
    sameAccount();
    if (isAutoIdle(p)) {
        if (settings.store.idleTimeout === 0 && chosen === "online") return { ...p, status: "online", since: 0 };
        // (not known yet: what goes out when you come back tells, "online" only if that was picked)
        if (chosen === undefined || chosen === "online") {   // away (again): the next time you come back asks (again)
            forget();
            away = p.since > 0 ? p.since : Date.now();
        }
        return undefined;
    }
    if (p.status === "unknown") return held ? { ...p, status: "idle", since: held, afk: false } : undefined;
    chosen = p.status;
    if (p.status !== "online") { forget(); return undefined; }   // you picked a status
    if (away && canRemain && (settings.store as any).remainInIdle) {
        held = away;
        away = 0;
        askToGoOnline();
    }
    away = 0;
    return held ? { ...p, status: "idle", since: held, afk: false } : undefined;
}

export default definePlugin({
    name: "CustomIdle",
    description: "Allows you to set the time before Discord goes idle (or disable auto-idle)",
    tags: ["Activity", "Customisation"],
    authors: [Devs.newwares],
    privacy: [
        { text: "Changes after how many minutes others see you as idle, and can keep you idle until you say you are back." },
    ],
    security: [],
    settings,

    start() {
        chosen = undefined;
        forget();
        gen = accountGeneration();
        unlisten = onAccountsChange(sameAccount);
    },

    stop() {
        unlisten?.();
        release();   // (its notice goes with the plugin)
        forget();
    },

    gatewaySend: {
        IDENTIFY(d: any) {
            const p = rewrite(d?.presence);
            return p ? { ...d, presence: p } : undefined;
        },
        PRESENCE_UPDATE: rewrite,
    },
});
