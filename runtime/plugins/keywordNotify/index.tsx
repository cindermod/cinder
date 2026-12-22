/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated, camila314, and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/keywordNotify/index.tsx
//
// Upstream adds you to the mentions of a message that matches, so Discord pings you for it and
// highlights it. This does the same to the message as it arrives and to loaded history. Different:
// - no "Keywords" tab in the inbox, as Phoenix's inbox takes no tab, so there is no log either;
// - your own messages are left alone (upstream marks them too);
// - a keyword that isn't a valid regular expression is said to be one in the settings.

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, UserStore } from "@webpack/common";

import { KeywordEntries } from "./KeywordEntries";

export enum ListType {
    BlackList = "BlackList",
    Whitelist = "Whitelist"
}

export interface KeywordEntry {
    regex: string;
    ignoreCase: boolean;
    ignoreBots?: boolean;
    whitelist: string[];
    blacklist: string[];
    listPriority: ListType;
}

const KEYWORD_ENTRIES_KEY = "KeywordNotify_keywordEntries";

let entries: KeywordEntry[] = [];
export const getEntries = () => entries;

// The patterns, compiled once: every message asks for them. null: not a valid one.
const compiled = new Map<string, RegExp | null>();
export function patternOf({ regex, ignoreCase }: KeywordEntry) {
    const key = (ignoreCase ? "i" : "") + "/" + regex;
    let r = compiled.get(key);
    if (r === undefined) {
        try { r = new RegExp(regex, ignoreCase ? "i" : ""); } catch { r = null; }
        compiled.set(key, r);
    }
    return r;
}

export function saveEntries(next: KeywordEntry[]) {
    entries = next;
    compiled.clear();
    return DataStore.set(KEYWORD_ENTRIES_KEY, entries);
}

export const newEntry = (): KeywordEntry => ({
    regex: "", ignoreCase: false, ignoreBots: true, whitelist: [], blacklist: [], listPriority: ListType.BlackList,
});

const settings = definePluginSettings({
    keywords: {
        type: OptionType.COMPONENT,
        description: "Manage keywords",
        component: () => <KeywordEntries />
    }
});

// Whether this entry is for this message, before its text is looked at.
function applies(entry: KeywordEntry, m: any) {
    const guildId = m.guild_id ?? ChannelStore.getChannel(m.channel_id)?.guild_id;
    const listed = (ids: string[]) => ids.some(id => id === m.channel_id || id === m.author.id || (guildId != null && id === guildId));
    const isInWhitelist = listed(entry.whitelist), isInBlacklist = listed(entry.blacklist);

    if (isInWhitelist && isInBlacklist) {
        if (entry.listPriority !== ListType.Whitelist) return false;
    } else if (isInBlacklist || (entry.whitelist.length && !isInWhitelist)) return false;

    return !(m.author.bot && entry.ignoreBots && !entry.whitelist.includes(m.author.id));
}

function* textsOf(m: any) {
    yield m.content;
    for (const embed of m.embeds ?? []) {
        yield embed.description;
        yield embed.title;
        for (const field of embed.fields ?? []) {
            yield field.value;
            yield field.name;
        }
    }
}

function matches(m: any) {
    return entries.some(entry => {
        if (!entry.regex || !applies(entry, m)) return false;
        const pattern = patternOf(entry);
        if (!pattern) return false;
        for (const text of textsOf(m)) if (typeof text === "string" && pattern.test(text)) return true;
        return false;
    });
}

// True when it changed the message.
function applyKeywordEntries(m: any) {
    const me: any = UserStore.getCurrentUser();
    if (!entries.length || !me || !m?.author || m.author.id === me.id) return false;
    if (m.mentions?.some((u: any) => u.id === me.id) || !matches(m)) return false;
    // A whole user, as Discord sends them: Phoenix reads the message's mentions as such.
    m.mentions = [...m.mentions ?? [], {
        id: me.id, username: me.username, discriminator: me.discriminator ?? "0", global_name: me.global_name ?? null,
        avatar: me.avatar ?? null, public_flags: me.public_flags ?? 0
    }];
    return true;
}

export default definePlugin({
    name: "KeywordNotify",
    authors: [
        { name: "camila314", id: 738592270617542716n },
        { name: "x3rt", id: 131602100332396544n },
        { name: "benjas333", id: 456577284464443394n }
    ],
    description: "Sends a notification if a given message matches certain keywords or regexes",
    tags: ["Notifications", "Utility"],
    settings,

    async start() {
        const saved = await DataStore.get(KEYWORD_ENTRIES_KEY);
        entries = Array.isArray(saved) ? saved.map(e => ({ ...newEntry(), ...e })) : [];
    },

    gateway: {
        MESSAGE_CREATE(d) { if (applyKeywordEntries(d)) return d; },
        // (an update without the author carries only what changed, the mentions not among it)
        MESSAGE_UPDATE(d) { if (applyKeywordEntries(d)) return d; },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any) {
            if (!Array.isArray(body)) return;
            let changed = false;
            for (const m of body) changed = applyKeywordEntries(m) || changed;
            return changed ? body : undefined;
        },
    },
});
