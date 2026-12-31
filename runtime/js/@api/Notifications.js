/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's showNotification. Like Vencord, Settings.notifications.useNative picks where it shows:
// "not-focused" (default) a system notification when Discord isn't the foreground window and an
// in-app one when it is, "always" the system's only, "never" in-app only. In-app notifications are
// Phoenix's own toasts ("title: body"), which can't be clicked and go away on their own, so a
// notification with onClick or permanent stays a system notification unless the style is "never".
import { Settings } from "@api/Settings";

const C = globalThis.__cinder;
const N = globalThis.__native;

let nextId = 1;
const clicks = new Map();   // onClick runs under the plugin that showed it
C.removed.add(name => {
    for (const [id, c] of clicks) if (C.registeredBy(c.source, name)) clicks.delete(id);
});
C.notificationClick = id => {
    const c = clicks.get(id);
    clicks.delete(id);
    try { if (typeof c?.fn === "function") C.runAs(c.owner, c.fn); } catch (e) { C.report("notification click", e); }
};

// The Notification Log (Vencord's): kept natively, in Cinder's folder, so the settings tab can
// show it and it survives restarts. The in-memory copy covers a runtime without it.
const log = [];
function persistNotification(data) {
    if (data.noPersist) return;
    const limit = Settings.notifications.logLimit;
    const timestamp = Date.now();
    if (N.notifLogAdd) {
        N.notifLogAdd(JSON.stringify({ title: String(data.title ?? ""), body: String(data.body ?? ""), timestamp }), Number(limit) || 0);
        return;
    }
    log.unshift({ title: data.title, body: data.body, icon: data.icon, image: data.image, color: data.color, timestamp, id: String(timestamp) });
    if (log.length > limit) log.length = Math.max(0, limit);
}
function readLog() {
    if (!N.notifLogGet) return log.slice();
    try { return JSON.parse(N.notifLogGet()); } catch { return []; }
}

function shouldBeNative(data) {
    const { useNative } = Settings.notifications;
    if (useNative === "always") return true;
    if (useNative !== "never" && (data.onClick || data.permanent)) return true;
    if (useNative === "not-focused") return !N.appFocused?.();
    return false;
}

// Returns true (Cinder's) when it was a toast, which nobody can click or close.
export function showNotification(data = {}) {
    const { title, body, onClick } = data;
    persistNotification(data);
    if (!shouldBeNative(data)) {
        const text = [title, body].filter(Boolean).map(String).join(": ");
        if (N.toast?.(text, 0)) {
            // The caller's timer, as its own setTimeout would be: onClose runs under it.
            if (data.onClose) C.timers.set(() => data.onClose(), Settings.notifications.timeout, { owner: C.currentOwner() });
            return true;
        }
    }
    const id = onClick ? String(nextId++) : "";   // (none: the system needn't wait for a click)
    if (onClick) {
        clicks.set(id, { fn: onClick, owner: C.currentOwner(), source: C.registrationSource() });
        if (clicks.size > 64) clicks.delete(clicks.keys().next().value);
    }
    N.notify(String(title ?? "Cinder"), String(body ?? ""), id);
}

export async function requestPermission() { return true; }
export function getNotificationLog() { return readLog(); }
export function useLogs() { return [readLog(), false]; }
