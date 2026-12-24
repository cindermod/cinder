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

const settings = definePluginSettings({
    backgroundCheck: {
        type: OptionType.BOOLEAN,
        description: "Check for new sessions in the background, and display notifications when they are detected",
        default: false,
        restartNeeded: true
    },
    checkInterval: {
        description: "How often to check for new sessions in the background (if enabled), in minutes",
        type: OptionType.NUMBER,
        default: 20,
        restartNeeded: true
    }
});

const savedSessionsCache = new Map<string, { name: string; isNew: boolean; }>();
const getDataKey = () => `BetterSessions_savedSessions_${UserStore.getCurrentUser()?.id}`;
let loaded = false, firstRun = false;

async function load() {
    if (loaded || !UserStore.getCurrentUser()) return;
    const saved = await DataStore.get(getDataKey()) as Map<string, { name: string; isNew: boolean; }> | undefined;
    firstRun = saved == null;
    saved?.forEach((data, idHash) => savedSessionsCache.set(idHash, data));
    loaded = true;
}

async function checkSessions(sessions: any[]) {
    await load();
    if (!loaded) return;
    // The very first list (nothing saved yet) is the baseline, not a notification per session.
    const first = firstRun;
    firstRun = false;
    const current = new Set<string>();
    for (const session of sessions) {
        current.add(session.id_hash);
        if (savedSessionsCache.has(session.id_hash)) continue;
        savedSessionsCache.set(session.id_hash, { name: "", isNew: !first });
        if (first) continue;
        const ci = session.client_info ?? {};
        showNotification({
            title: "BetterSessions",
            body: `New session:\n${ci.os} · ${ci.platform} · ${ci.location}`,
            permanent: true,
        });
    }
    for (const idHash of [...savedSessionsCache.keys()]) if (!current.has(idHash)) savedSessionsCache.delete(idHash);
    await DataStore.set(getDataKey(), savedSessionsCache);
}

export default definePlugin({
    name: "BetterSessions",
    description: "Enhances the sessions (devices) menu. Allows you to view exact timestamps, give each session a custom name, and receive notifications about new sessions.",
    authors: [Devs.amia],
    privacy: [
        { text: "Keeps a list of your signed-in devices on this computer." },
    ],
    security: [],
    requires: ["signin"],
    tags: ["Notifications", "Customisation", "Utility"],
    settings,

    start() {
        const check = () => RestAPI.get({ url: "/auth/sessions" })
            .then(r => Array.isArray(r.body?.user_sessions) && checkSessions(r.body.user_sessions))
            .catch(() => { });
        // Vencord checks once on start (backgroundCheck or not); here after Phoenix's own startup requests.
        this.timeout = setTimeout(check, 30_000);
        if (settings.store.backgroundCheck)
            this.interval = setInterval(check, Math.max(1, settings.store.checkInterval) * 60_000);
    },

    stop() {
        clearTimeout(this.timeout);
        clearInterval(this.interval);
    },

    httpResponse: {
        "GET /auth/sessions"(body, { status }) {
            if (status === 200 && Array.isArray(body?.user_sessions)) checkSessions(body.user_sessions);
        },
    },
});
