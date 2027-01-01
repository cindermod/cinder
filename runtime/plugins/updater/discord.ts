/*
 * Cinder, a Discord client mod
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * A version of Discord stops working 14 days after Discord made it. Cinder's launcher says when that is for the one that is open
 * (discord-end.json, launcher/cinder.py tell_end), gets the new one and opens it. This says it on the Updater's page and in a
 * notice, and hands over what the user clicked. It works the same with Cinder's own updates turned off.
 */

import { removeNotices, showNotice } from "@api/Notices";
import { SelectedChannelStore, showToast, Toasts } from "@webpack/common";

const N = (globalThis as any).__native;

export interface DiscordEnd {
    version: string;         // the Discord that is open
    end: number;             // when it stops working (seconds, UTC)
    day: string;             // the same as the user's Windows writes it: "5 January" and "23:20"
    time: string;
    ready: string;           // the newer version that opens after a restart, or ""
    getting: boolean;        // a newer version is here and Cinder prepares it
    why: "" | "unsupported" | "failed" | "offline" | "none";   // why there is no newer one
    tried: number;           // when the launcher looked for a newer one because the user asked for it
    go: number;              // the launcher waits for Discord to close since then (0: it doesn't)
}

const DAY = 24 * 60 * 60 * 1000;
export const SOON_MS = 5 * DAY, LAST_MS = 2 * DAY;
export type DiscordAction = "get" | "restart";
const LABEL: Record<DiscordAction, string> = { get: "Update now", restart: "Restart now" };

export function endOf(info: any): DiscordEnd | null {
    const d = info?.discord;
    return info?.installed && d && typeof d.end === "number" && d.end > 0 && typeof d.day === "string" && d.day ? d : null;
}

export interface EndView { text: string; detail?: string; action: DiscordAction | null; button?: string; last: boolean; key: string; }

// What the page and the notice say. null: nothing to say. Pure: tested in test/discord_end_test.mjs.
export function describeEnd(d: DiscordEnd | null, now = Date.now()): EndView | null {
    if (!d) return null;
    const left = d.end * 1000 - now;
    const last = left <= LAST_MS;
    const text = left <= 0 ? "This version of Discord has stopped working."
        : last ? `This version of Discord stops working on ${d.day} at ${d.time}.`
        : `This version of Discord stops working on ${d.day}.`;
    const view = (stage: string, detail: string | undefined, action: DiscordAction | null): EndView =>
        ({ text, detail, action, button: action ? LABEL[action] : undefined, last, key: `${d.version}|${d.end}|${last ? "last" : "soon"}|${stage}` });
    if (d.ready) return view(`ready ${d.ready}`, "The new version is ready. It opens the next time you start Discord.", "restart");
    if (d.getting) return view("getting", "Cinder is preparing the new version.", null);
    if (left > SOON_MS) return view("early", undefined, null);
    switch (d.why) {
        case "unsupported": return view("unsupported", "Cinder doesn’t support the new version yet. It keeps looking.", null);
        case "none": return view("none", "Discord hasn’t released a new version yet.", null);
        case "offline": return view("offline", "Cinder can’t reach Discord’s server to get the new version.", "get");
        case "failed": return view("failed", "Cinder couldn’t get the new version.", "get");
        default: return view("get", undefined, "get");
    }
}

// The notice for a state, or null. One that was closed or answered (seen: its key, and when) comes back when there is something
// new to say, else a day later. The new version isn't worth a notice before the last days: it opens with the next start anyway.
export function endNotice(d: DiscordEnd | null, seen: { key?: string; at?: number; } | undefined, now = Date.now()): EndView | null {
    const v = describeEnd(d, now);
    if (!v || d!.end * 1000 - now > SOON_MS || d!.getting) return null;
    if (!v.action && !v.last) return null;
    const ago = now - (seen?.at ?? 0);
    return seen?.key === v.key && ago >= 0 && ago < DAY ? null : v;
}

let triedBefore = 0;
let getting = false;         // Update now was clicked: the notice for that is gone until something else is so
const failed = () => showToast("Cinder couldn’t send the request to the launcher. Try again or check Cinder’s log.", Toasts.Type.FAILURE);

export function askDiscord(action: DiscordAction): boolean {
    if (!N.discordRequest?.(action)) { failed(); return false; }
    if (action === "get") {
        getting = true;
        triedBefore = endOf(read())?.tried ?? 0;
        showToast("Cinder is getting the new version of Discord. It tells you when it’s ready.", Toasts.Type.MESSAGE);
        soon();
    } else {
        showToast("Discord restarts in a moment.", Toasts.Type.MESSAGE);
        setTimeout(() => quit(), 1000);
    }
    return true;
}

// The launcher first says that it is there to open Discord again (go), then discordQuit closes it.
function quit(tries = 15) {
    N.discordQuit?.();       // (it only returns when Discord isn't closed)
    if (tries > 1) setTimeout(() => quit(tries - 1), 2000);
    else showToast("Cinder couldn’t restart Discord. Close Discord completely and open it again.", Toasts.Type.MESSAGE);
}

let soonTimer: any = null, shownKey: string | undefined, read: () => any = () => null, store: { get(): any; set(v: any): void; } | null = null;
export const EVERY_MS = 60 * 1000;

export function tellEnd(info: any, now = Date.now()) {
    const d = endOf(info), seen = store?.get();
    const v = endNotice(d, seen, now);
    if (getting && v?.action === "get") return;      // (just asked for: nothing new to say)
    if (shownKey !== undefined && shownKey !== v?.key) {
        shownKey = undefined;
        removeNotices((n: any) => n.discordEnd !== undefined);
    }
    if (!v || shownKey === v.key || SelectedChannelStore.getVoiceChannelId()) return;    // (not over a call: a later round says it)
    shownKey = v.key;
    const answered = () => { if (shownKey === v.key) shownKey = undefined; store?.set({ key: v.key, at: Date.now() }); };
    showNotice({
        message: v.detail ? `${v.text} ${v.detail}` : v.text,
        buttonText: v.button ?? "OK",
        color: v.last ? "danger" : "warning",
        discordEnd: v.key,
        everyAccount: true,
        onClosed: answered,
        callback: ({ dismiss }: any) => {
            if (v.action && !askDiscord(v.action)) return;            // (the notice stays, to try again)
            answered();
            dismiss?.();
        },
        // A click anywhere on a Windows notification never closes Discord.
        notificationButton: v.action === "restart" ? "OK" : undefined,
        onNotificationClick: () => {
            if (v.action === "get" && !askDiscord("get")) return;
            if (v.action === "restart") showToast("The new version opens the next time you start Discord.", Toasts.Type.MESSAGE);
            answered();
        },
    });
}

// After Update now: look every few seconds for up to 15 minutes, so that "ready" comes when it is.
function soon(rounds = 60) {
    if (soonTimer) clearInterval(soonTimer);
    soonTimer = setInterval(() => {
        const info = read(), d = endOf(info);
        const over = !!d?.ready || !!d?.why && (d.tried ?? 0) > triedBefore;
        if (over || --rounds <= 0) { clearInterval(soonTimer); soonTimer = null; getting = false; }
        if (over && !d!.ready) showToast(describeEnd(d)?.detail ?? "Cinder couldn’t get the new version.", Toasts.Type.MESSAGE);
        tellEnd(info);
    }, 15 * 1000);
}

let timer: any = null;
export function startEnd(readInfo: () => any, seen: NonNullable<typeof store>) {
    read = readInfo;
    store = seen;
    timer = setInterval(() => tellEnd(read()), EVERY_MS);
}
export function stopEnd() {
    for (const t of [timer, soonTimer]) if (t) clearInterval(t);
    timer = soonTimer = null;
    getting = false;
    shownKey = undefined;
}
