/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterSessions (Devs.amia).
 *
 * The new-session notifications work from the session list Phoenix loads itself (Settings >
 * Devices): every session Cinder has not seen before raises a notification, and the list is kept
 * in the same DataStore key as Vencord's. Renaming sessions and the exact timestamps are drawn in
 * Discord's Devices page, which Cinder cannot draw into yet. As in Vencord, the list is checked
 * once at startup and, with the background check on, every few minutes (GET /auth/sessions,
 * through Phoenix's client).
 *
 * Deliberately not like Vencord: on the very first run (no saved session list yet) the sessions
 * found are saved without a notification each; Vencord notifies for every one of them, a flood at
 * install time. Every later start notifies about sessions new since the saved list, as Vencord does.
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { RestAPI, UserStore } from "@webpack/common";
import { requestTracker } from "cinder/accounts";
import { accountCertain, accountGeneration } from "cinder/stores";

const settings = definePluginSettings({
    backgroundCheck: {
        type: OptionType.BOOLEAN,
        description: "Check for new sessions in the background, and display notifications when they are detected",
        default: false,
        onChange: checkInBackground
    },
    checkInterval: {
        description: "How often to check for new sessions in the background (if enabled), in minutes",
        type: OptionType.NUMBER,
        default: 20,
        onChange: checkInBackground
    }
});

type SavedSessions = Map<string, { name: string; isNew: boolean; }>;
// One account's saved sessions. gen: which login they are for; after an account switch they are loaded anew.
interface Saved { gen: number; key: string; sessions: SavedSessions; firstRun: boolean; seen: Set<string>; applied: number; }
let saved: Saved | null = null;
let ownSession = "";   // the session an account switch signed in with: not news
let gen = accountGeneration();   // the last login seen (READY)
const requests = requestTracker();
let issued = 0, pendingDevices = 0, deviceOrder = 0;
let run = 0;   // counts the starts and stops: an answer to a check from before one is dropped
let running = false;
let interval: any;

// The timer of the background check, as the settings are now.
function checkInBackground() {
    clearInterval(interval);
    interval = undefined;
    if (running && settings.store.backgroundCheck)
        interval = setInterval(check, Math.max(1, Number(settings.store.checkInterval) || 20) * 60_000);
}

async function check() {
    // While Cinder isn't sure whose answers Discord gives, the list could be another account's.
    if (!accountCertain()) return checkSoon();
    const asked = accountGeneration(), askedIn = run, order = ++issued;
    try {
        const { body, status } = await RestAPI.get({ url: "/auth/sessions" });
        if (current(asked, askedIn)) await checkSessions(body, status, order);
    } catch { }
}

// Vencord checks once on start (backgroundCheck or not); here after Phoenix's own startup requests,
// and again after an account switch.
let timeout: any;
function checkSoon() {
    clearTimeout(timeout);
    if (running) timeout = setTimeout(check, 30_000);
}

// Still the same login and the same run of the plugin, and certain whose answers these are.
function current(login: number, started: number) {
    return login === accountGeneration() && started === run && accountCertain();
}

// null: nobody is signed in, or another account signed in (or the plugin stopped) meanwhile.
async function load(started: number): Promise<Saved | null> {
    const now = accountGeneration(), id = UserStore.getCurrentUser()?.id;
    if (!id) return null;
    if (saved?.gen === now) return saved;
    const key = `BetterSessions_savedSessions_${id}`;
    const stored = await DataStore.get(key) as SavedSessions | undefined;
    if (!current(now, started)) return null;
    if (saved?.gen !== now) saved = {
        gen: now, key, sessions: new Map(stored ?? []), firstRun: stored == null,
        seen: new Set(stored?.keys()), applied: 0,
    };
    return saved;
}

const valid = (s: any) => typeof s?.id_hash === "string" && s.id_hash.length > 0;
async function checkSessions(body: any, status: number, order: number) {
    const sessions = body?.user_sessions;
    if (!Array.isArray(sessions) || (status !== 200 && status !== 206)) return;
    const complete = status === 200 && !body.partial && sessions.every(valid);
    const started = run;
    const mine = await load(started);
    if (!mine || !current(mine.gen, started) || (mine.firstRun && !complete)) return;

    // Only an unambiguous, newer reply can retire sessions. An older one can still
    // tell us about a device we have not seen during this login.
    const replace = complete && order > mine.applied;
    const next = new Map(mine.sessions);
    const listed = new Set<string>();
    for (const session of sessions) {
        if (!valid(session)) continue;
        const id = session.id_hash;
        listed.add(id);
        if (next.has(id) || (!replace && mine.seen.has(id))) continue;
        const known = mine.firstRun || id === ownSession || mine.seen.has(id);
        next.set(id, { name: "", isNew: !known });
        if (known) continue;
        if (!current(mine.gen, started)) return;
        const ci = session.client_info ?? {};
        showNotification({
            title: "BetterSessions",
            body: `New session:\n${ci.os} · ${ci.platform} · ${ci.location}`,
            permanent: true,
        });
    }

    // Announce first. A stop during notification leaves the old list available on restart.
    if (!current(mine.gen, started)) return;
    if (replace) {
        for (const id of next.keys()) if (!listed.has(id)) next.delete(id);
        mine.applied = order;
    }
    for (const id of listed) mine.seen.add(id);
    mine.firstRun = false;
    mine.sessions = next;
    try { await DataStore.set(mine.key, next); }
    catch { console.warn("[BetterSessions] The device list could not be saved."); }
}

export default definePlugin({
    name: "BetterSessions",
    description: "Get notified when Discord reports a new session after the first device list loads.",
    authors: [Devs.amia],
    privacy: [
        { text: "Keeps a list of your signed-in devices on this computer." },
    ],
    security: [],
    requires: ["signin"],
    tags: ["Notifications", "Customisation", "Utility"],
    settings,

    start() {
        run++;
        running = true;
        gen = accountGeneration();
        checkSoon();
        checkInBackground();
    },

    stop() {
        run++;
        running = false;
        clearTimeout(timeout);
        clearInterval(interval);
    },

    flux: {
        READY({ authSessionIdHash }: any) {
            if (gen === accountGeneration()) return;
            gen = accountGeneration();
            ownSession = authSessionIdHash ?? "";
            checkSoon();
        },
    },

    httpRequest: {
        "GET /auth/sessions"(_body, { path }) {
            requests.sent(path);
            // Phoenix supplies the path but no request id. Overlapping replies are all ambiguous.
            deviceOrder = ++pendingDevices === 1 ? ++issued : 0;
        },
    },

    httpResponse: {
        "GET /auth/sessions"(body, { status, path }) {
            const order = pendingDevices ? deviceOrder : 0;
            if (pendingDevices) pendingDevices--;
            if (!requests.answered(path) || !accountCertain()) return;
            void checkSessions(body, status, order);
        },
    },
});
