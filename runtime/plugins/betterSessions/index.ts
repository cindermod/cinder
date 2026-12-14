/*
 * Cinder port of Vencord's BetterSessions (Devs.amia).
 *
 * The new-session notifications work from the session list Phoenix loads itself (Settings >
 * Devices): every session Cinder has not seen before raises a notification, and the list is kept
 * in the same DataStore key as Vencord's. Renaming sessions and the exact timestamps are drawn in
 * Discord's Devices page, which Cinder cannot draw into yet; the background check needs Discord's
 * API from Cinder, which is not available yet (both options are kept for when it is).
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { UserStore } from "@webpack/common";

const settings = definePluginSettings({
    backgroundCheck: {
        type: OptionType.BOOLEAN,
        description: "Check for new sessions in the background, and display notifications when they are detected (not available on Phoenix yet: sessions are checked when Phoenix loads its Devices page)",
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
let loaded = false;

async function load() {
    if (loaded || !UserStore.getCurrentUser()) return;
    const saved = await DataStore.get(getDataKey()) as Map<string, { name: string; isNew: boolean; }> | undefined;
    saved?.forEach((data, idHash) => savedSessionsCache.set(idHash, data));
    loaded = true;
}

async function checkSessions(sessions: any[]) {
    await load();
    // The first list ever seen is the baseline, not a flood of "new session" notifications.
    const first = savedSessionsCache.size === 0;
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
    tags: ["Notifications", "Customisation", "Utility"],
    settings,

    httpResponse: {
        "GET /auth/sessions"(body, { status }) {
            if (status === 200 && Array.isArray(body?.user_sessions)) checkSessions(body.user_sessions);
        },
    },
});
