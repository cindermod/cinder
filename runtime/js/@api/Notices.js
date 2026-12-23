/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Notices.tsx. A notice is Discord's bar across the top of the window; on Phoenix
// it is shown in Phoenix's own notice bar (core/notice.cpp): the message's text, the notice's
// button (buttonText, runs callback) and Phoenix's Dismiss button as the close button. One notice
// at a time, the rest wait in noticesQueue, as in Vencord. Without the bar (another Discord build)
// a notice becomes a Windows notification; clicking it runs the callback, or the notice's own
// onNotificationClick (Cinder's: a click anywhere on a notification is not the same as its button;
// notificationButton is what the notification then says that a click does).
// A notice stays, also when another server or page is opened, until the user closes it, its button's callback dismisses
// it, or the plugin that showed it is switched off. A plugin's notice can say something about the account it came from:
// it is shown in that account only and ends with a log out or another account's sign-in. everyAccount: true (Cinder's:
// nothing about an account is in it), like the core's own, stays then. onClosed (Cinder's) runs when the user closes it.
import { showNotification } from "@api/Notifications";

const C = globalThis.__cinder;
const N = globalThis.__native;

export const NoticeColors = { DEFAULT: "default", NEUTRAL: "neutral", BRAND: "brand", WARNING: "warning", DANGER: "danger", INFO: "info", STREAMER_MODE: "streamer-mode", CUSTOM: "custom", SPOTIFY: "spotify", PLAYSTATION: "playstation", PREMIUM_TIER_0: "premium-tier-0", PREMIUM_TIER_1: "premium-tier-1", PREMIUM_TIER_2: "premium-tier-2" };
// Phoenix's notice colour enum, in the same order as Discord's NoticeColors.
const COLOUR_INDEX = Object.fromEntries(Object.values(NoticeColors).map((c, i) => [c, i]));
export const VENCORD_NOTICE_TYPE = "VencordNotice";
export const noticesQueue = [];
export let currentNotice = undefined;

const text = n => n == null || typeof n === "boolean" ? "" : typeof n === "string" || typeof n === "number" ? String(n)
    : Array.isArray(n) ? n.map(text).join("") : n?.props?.children != null ? text(n.props.children) : "";

export function dismissNotice(notice) {
    if (notice?.cinderId) N.noticeClear?.(notice.cinderId);
}

export async function popNotice() {
    const notice = currentNotice;
    if (notice) {
        currentNotice = undefined;
        await dismissNotice(notice);
    }
    // A notice shown meanwhile (showNotice while this awaited) stays.
    if (!currentNotice) nextNotice();
}

// Takes back the notices that match (a function), the one that is up and those that wait.
export function removeNotices(match) {
    for (let i = noticesQueue.length; i--;) if (match(noticesQueue[i])) noticesQueue.splice(i, 1);
    if (currentNotice && match(currentNotice)) void popNotice();
}
C.dropNotices = name => removeNotices(n => n.cinderOwner === name);   // (js/cinder.js: its start failed)
C.pluginHooks.add({ stop(p) { C.dropNotices(p.name); } });

let account = "0";   // the user id of the last sign-in, "0" when it isn't known
const ofAccount = n => n.cinderOwner != null && !n.everyAccount;
// Somebody signed in (cinder/stores.js; id: who), or logged out (cinder/accounts.js; no id).
export function noticeAccount(id) {
    if (!id || (account !== "0" && account !== String(id))) removeNotices(ofAccount);
    if (id) account = String(id);
}
C.noticeAccount = noticeAccount;

// onShown (Cinder's): the notice reached the front and was handed to Discord. That doesn't say that it was on the screen:
// what must be remembered as seen goes by onClosed and the button.
function delivered(n) {
    if (typeof n.onShown !== "function" || n.cinderShown) return;   // (once, also when it moves from the bar to a notification)
    n.cinderShown = true;
    try { C.runAs(n.cinderOwner, n.onShown, n); } catch (e) { C.report("notice", e); }
}

export function nextNotice() {
    currentNotice = noticesQueue.shift();
    if (!currentNotice) return;
    const n = currentNotice;
    const shown = N.noticeShow?.(n.cinderId, text(n.message), n.buttonText ?? "", COLOUR_INDEX[n.color] ?? 0, ofAccount(n) ? account : undefined);
    if (shown) return delivered(n);
    // No notice bar on this build: a toast for a notice that asks for one, else a Windows notification.
    if (n.toast && N.toast?.(text(n.message), 0)) {
        currentNotice = undefined;
        delivered(n);
        if (!currentNotice) nextNotice();
        return;
    }
    console.info(`[Cinder] notice #${n.cinderId}: there is no notice bar, sent as a notification`);
    showNotification({
        title: "Cinder",
        body: text(n.message) + (n.buttonText ? ` (click: ${n.notificationButton ?? n.buttonText})` : ""),
        onClick: () => (typeof n.onNotificationClick === "function"
            ? C.runAs(n.cinderOwner, n.onNotificationClick, n)
            : C.runAs(n.cinderOwner, n.callback, n, { event: undefined })),
    });
    currentNotice = undefined;
    delivered(n);
    if (!currentNotice) nextNotice();
}

C.noticeEvent = (id, what) => {
    const n = currentNotice;
    if (!n || String(n.cinderId) !== String(id)) return;
    // Work that a plugin left behind can show one after it was switched off: nothing of it runs any more.
    if (n.cinderOwner != null && C.startOf(n.cinderOwner) === 0) return removeNotices(x => x === n);
    try {
        if (what === "button") C.runAs(n.cinderOwner, n.callback, n, { event: undefined });
        else if (what === "off") {   // Discord's bar isn't one Cinder can use: this one again, now as a notification
            noticesQueue.unshift(n);
            nextNotice();
        }
        else {   // closed with Dismiss, or Discord wouldn't keep it in the bar
            currentNotice = undefined;
            try { if (what === "close" && typeof n.onClosed === "function") C.runAs(n.cinderOwner, n.onClosed, n); }
            finally { if (!currentNotice) nextNotice(); }
        }
    } catch (e) { C.report("notice", e); }
};

function buildLegacyNotice(message, buttonText, onOkClick) {
    return { message, buttonText, callback: onOkClick };
}

export function showNotice(messageOrNotice, buttonText, onOkClick) {
    const notice = messageOrNotice && typeof messageOrNotice === "object" && "message" in messageOrNotice && !messageOrNotice.props
        ? messageOrNotice
        : buildLegacyNotice(messageOrNotice, buttonText, onOkClick);

    const cinderId = C.noticeId();   // (one counter with the core's own notices: js/cinder.js)
    const fullNotice = {
        id: String(cinderId),
        cinderId,
        ...notice,
        // Vencord defaults the button to "Dismiss"; Phoenix's bar has its own Dismiss button, so
        // without buttonText and callback there is no second one.
        buttonText: notice.buttonText || (notice.callback ? "Dismiss" : ""),
        callback(event) {
            const dismiss = async () => {
                if (currentNotice === fullNotice) {
                    currentNotice = undefined;
                    await dismissNotice(fullNotice);
                    if (!currentNotice) nextNotice();
                }
            };
            if (notice.callback) notice.callback({ event, dismiss });
            else dismiss();
        },
        type: VENCORD_NOTICE_TYPE,
        cinderOwner: C.currentOwner(),   // its callback runs under the plugin that showed it
    };
    noticesQueue.push(fullNotice);
    if (!currentNotice) nextNotice();
}

export function _renderNotice() { return null; }
