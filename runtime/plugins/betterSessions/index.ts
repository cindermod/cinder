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
interface Saved { gen: number; key: string; sessions: SavedSessions; firstRun: boolean; }
let saved: Saved | null = null;
let ownSession = "";   // the session an account switch signed in with: not news
let gen = accountGeneration();   // the last login seen (READY)
const requests = requestTracker();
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
    const asked = accountGeneration(), askedIn = run;
    try {
        const { body } = await RestAPI.get({ url: "/auth/sessions" });
        if (askedIn === run && asked === accountGeneration() && accountCertain() && Array.isArray(body?.user_sessions)) await checkSessions(body.user_sessions);
    } catch { }
}

// Vencord checks once on start (backgroundCheck or not); here after Phoenix's own startup requests,
// and again after an account switch.
let timeout: any;
function checkSoon() {
    clearTimeout(timeout);
    if (running) timeout = setTimeout(check, 30_000);
}

// null: nobody is signed in, or another account signed in meanwhile.
async function load(): Promise<Saved | null> {
    const now = accountGeneration(), id = UserStore.getCurrentUser()?.id;
    if (!id) return null;
    if (saved?.gen === now) return saved;
    const key = `BetterSessions_savedSessions_${id}`;
    const stored = await DataStore.get(key) as SavedSessions | undefined;
    if (now !== accountGeneration()) return null;
    if (saved?.gen !== now) saved = { gen: now, key, sessions: new Map(stored ?? []), firstRun: stored == null };
    return saved;
}

// sessions: the list of the account that is signed in now.
async function checkSessions(sessions: any[]) {
    const askedIn = run;
    const mine = await load();
    if (!mine || askedIn !== run) return;
    // The very first list (nothing saved yet) is the baseline, not a notification per session.
    const first = mine.firstRun;
    mine.firstRun = false;
    const current = new Set<string>();
    for (const session of sessions) {
        current.add(session.id_hash);
        if (mine.sessions.has(session.id_hash)) continue;
        const known = first || session.id_hash === ownSession;
        mine.sessions.set(session.id_hash, { name: "", isNew: !known });
        if (known) continue;
        const ci = session.client_info ?? {};
        showNotification({
            title: "BetterSessions",
            body: `New session:\n${ci.os} · ${ci.platform} · ${ci.location}`,
            permanent: true,
        });
    }
    for (const idHash of [...mine.sessions.keys()]) if (!current.has(idHash)) mine.sessions.delete(idHash);
    await DataStore.set(mine.key, mine.sessions);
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
        "GET /auth/sessions"(_body, { path }) { requests.sent(path); },
    },

    httpResponse: {
        "GET /auth/sessions"(body, { status, path }) {
            if (!requests.answered(path) || !accountCertain()) return;
            if (status === 200 && Array.isArray(body?.user_sessions)) checkSessions(body.user_sessions);
        },
    },
});
