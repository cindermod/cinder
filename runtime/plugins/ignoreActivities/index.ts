/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's IgnoreActivities (Devs.Nuckyz, Devs.Kylie).
 * Vencord filters the LocalActivityStore; Phoenix has no such store, so this filters the activities
 * in the presence Phoenix sends (IDENTIFY's and every op 3). Ignored activities still show for you
 * locally. Per-activity toggles from the Registered Games tab are not available: use the ids / names
 * list; a Vencord import's toggled-off activities (ignoredActivities) are honoured.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const enum FilterMode { Whitelist, Blacklist }

// ifUnreadable: a saved value that isn't what the option takes hides more, never less. null for the lists and
// their mode: what they said isn't known, so whatever they could have hidden is hidden.
const settings = definePluginSettings({
    listMode: {
        type: OptionType.SELECT,
        description: "Change the mode of the filter list",
        ifUnreadable: null,
        options: [
            { label: "Whitelist", value: FilterMode.Whitelist, default: true },
            { label: "Blacklist", value: FilterMode.Blacklist },
        ],
    },
    idsList: {
        type: OptionType.STRING,
        description: "Application ids, comma separated. Whitelist: always shown, even when their type is ignored. Blacklist: always hidden",
        default: "",
        ifUnreadable: null,
    },
    ignoredNames: {
        type: OptionType.STRING,
        description: "Activity names to always hide, comma separated (e.g. a game's name)",
        default: "",
        ifUnreadable: null,
    },
    ignorePlaying: {
        type: OptionType.BOOLEAN,
        description: "Ignore all playing activities (These are usually game and RPC activities)",
        default: false,
        ifUnreadable: true,
    },
    ignoreStreaming: {
        type: OptionType.BOOLEAN,
        description: "Ignore all streaming activities",
        default: false,
        ifUnreadable: true,
    },
    ignoreListening: {
        type: OptionType.BOOLEAN,
        description: "Ignore all listening activities (These are usually Spotify activities)",
        default: false,
        ifUnreadable: true,
    },
    ignoreWatching: {
        type: OptionType.BOOLEAN,
        description: "Ignore all watching activities",
        default: false,
        ifUnreadable: true,
    },
    ignoreCompeting: {
        type: OptionType.BOOLEAN,
        description: "Ignore all competing activities (These are normally special game activities)",
        default: false,
        ifUnreadable: true,
    },
    // Vencord's list of activities turned off one by one ({ id, name, type }: id is the application
    // id, or a game's exe path). Cinder has no toggles to fill it yet; it comes with a Vencord import.
    ignoredActivities: {
        type: OptionType.CUSTOM,
        default: [] as { id: string; name?: string; type?: number; }[],
    },
});

const list = (s: string) => s.split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
// undefined: the list can't be read
const listed = (s: string | null, x: string) => s === null ? undefined : list(s).includes(x);

function isActivityTypeIgnored(type: number, id?: string) {
    if (id) {
        const whitelist = settings.store.listMode === FilterMode.Whitelist, inList = listed(settings.store.idsList, id);
        if (inList) return !whitelist;
        if (inList === undefined && !whitelist) return true;
    }
    switch (type) {
        case 0: return settings.store.ignorePlaying;
        case 1: return settings.store.ignoreStreaming;
        case 2: return settings.store.ignoreListening;
        case 3: return settings.store.ignoreWatching;
        case 5: return settings.store.ignoreCompeting;
    }
    return false;
}

export function isActivityNotIgnored(a: { type: number; application_id?: string; name?: string; }) {
    if (a.type === 4) return true;   // custom status is not an activity here
    if (isActivityTypeIgnored(a.type, a.application_id)) return false;
    if (a.name && listed(settings.store.ignoredNames, a.name.toLowerCase()) !== false) return false;
    const ignored = settings.store.ignoredActivities;
    if (!Array.isArray(ignored)) return false;
    if (!ignored.length) return true;
    // As Vencord: a listed application is hidden unless the whitelist names it. A game without an
    // application id is listed by exe path; Vencord finds that path from the running game of the same
    // name, Cinder has no running games, so the name is matched instead.
    if (a.application_id != null) {
        return !ignored.some(i => i?.id === a.application_id)
            || (settings.store.listMode === FilterMode.Whitelist && listed(settings.store.idsList, a.application_id) === true);
    }
    return !(a.name && ignored.some(i => i?.name === a.name && !/^\d+$/.test(i.id ?? "")));
}

export default definePlugin({
    name: "IgnoreActivities",
    authors: [Devs.Nuckyz, Devs.Kylie],
    privacy: [],
    security: [],
    description: "Ignore activities from showing up on your status ONLY. Pick which ones by type, application id or name below. When Discord connects before this plugin is ready, others see no activity of yours at first: on Windows and macOS until the next one starts or your status changes, on Linux until the plugin is ready and Discord has sent your status once.",
    tags: ["Activity", "Privacy", "Customisation"],
    settings,
    protects: ["activities"],   // a presence it couldn't check goes out without activities

    gatewaySend: {
        // The presence Phoenix connects with (a game already running at start).
        IDENTIFY(d) {
            const activities = d?.presence?.activities;
            if (!Array.isArray(activities)) return;
            const kept = activities.filter(isActivityNotIgnored);
            if (kept.length !== activities.length) return { ...d, presence: { ...d.presence, activities: kept } };
        },
        PRESENCE_UPDATE(d) {
            if (!Array.isArray(d?.activities)) return;
            const kept = d.activities.filter(isActivityNotIgnored);
            if (kept.length !== d.activities.length) return { ...d, activities: kept };
        },
    },
});
