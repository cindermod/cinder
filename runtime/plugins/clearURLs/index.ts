/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import {
    MessageObject
} from "@api/MessageEvents";
import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

const CLEAR_URLS_JSON_URL = "https://raw.githubusercontent.com/ClearURLs/Rules/master/data.min.json";

interface Provider {
    urlPattern: string;
    completeProvider: boolean;
    rules?: string[];
    rawRules?: string[];
    referralMarketing?: string[];
    exceptions?: string[];
    redirections?: string[];
    forceRedirection?: boolean;
}

interface ClearUrlsData {
    providers: Record<string, Provider>;
}

interface RuleSet {
    name: string;
    urlPattern: RegExp;
    rules?: RegExp[];
    rawRules?: RegExp[];
    exceptions?: RegExp[];
}

const logger = new Logger("ClearURLs");

// Cinder: Vencord loads the rules once, at the start. Without internet at that moment links would keep their
// tracking until the next start, so Cinder goes on trying: with growing pauses, and at once when Discord is
// connected again or a link is sent. Until they are there, the settings say so.
const FIRST = 5000, LONGEST = 5 * 60_000;   // ms, between two tries
const SOON = 5000;                          // not sooner after a try than this, whatever happens
let running = false, loaded = false, loading = false;
let timer: any, pause = FIRST, last = -Infinity;   // last: when it was last tried
const now = (): number => (globalThis as any).__native.now();

// The rules that can be used. A pattern that is missing or blank would match every link, or every parameter.
function rulesFrom(data: ClearUrlsData) {
    const pattern = (v: unknown, parameter = false) => {
        if (typeof v !== "string" || !v.trim()) throw new Error("not a pattern");
        // Only query rules match a whole name. Providers, exceptions and raw rules match parts of a URL.
        return new RegExp(parameter ? `^(?:${v})$` : v, "i");
    };
    const all = (list: unknown) => {
        if (list != null && !Array.isArray(list)) throw new Error("not a list");
        return (list ?? []) as unknown[];
    };
    const usable = (list: unknown, parameter = false) => all(list).flatMap(v => {
        try { return [pattern(v, parameter)]; } catch { return []; }
    });
    const made: RuleSet[] = [];
    for (const [name, provider] of Object.entries(data?.providers ?? {})) {
        try {
            // Without one of its exceptions a provider would change links that it mustn't.
            const set = {
                name,
                urlPattern: pattern(provider?.urlPattern),
                exceptions: all(provider.exceptions).map(v => pattern(v)),
                rules: usable(provider.rules, true),
                rawRules: usable(provider.rawRules)
            };
            if (set.rules.length || set.rawRules.length) made.push(set);
        } catch (e) { logger.warn(`left out the rules for ${name}:`, e); }
    }
    if (!made.length) throw new Error("no usable rules in the answer");
    return made;
}

const siteOf = (url: URL) => `${url.protocol}//${url.username}:${url.password}@${url.host}`;

const settings = definePluginSettings({
    status: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => {
            if (!running) return Paragraph({ children: "ClearURLs is off. It leaves links unchanged." });
            if (!loaded) return Paragraph({ children: "The rules aren't loaded yet, so links are sent unchanged. Cinder keeps trying." });
            return Paragraph({ children: "Rules loaded. ClearURLs checks links when you send or edit a message." });
        },
    },
});

export default definePlugin({
    name: "ClearURLs",
    description: "Automatically removes tracking elements from URLs you send",
    tags: ["Privacy", "Utility"],
    authors: [Devs.adryd, Devs.thororen],
    privacy: [
        { text: "Downloads its list of link rules from GitHub.",
          contacts: ["raw.githubusercontent.com"] },
    ],
    security: [
        { text: "Uses downloaded rules to change links in messages you send or edit." },
    ],
    requires: ["message.send"],

    settings,

    rules: [] as RuleSet[],

    start() {
        running = true;
        pause = FIRST;
        const rest = last + SOON - now();
        if (rest > 0) timer = setTimeout(() => this.load(), rest); else this.load();
    },

    stop() {
        running = loaded = false;
        clearTimeout(timer);
        timer = undefined;
        this.rules = [];
    },

    flux: {
        CONNECTION_OPEN() { this.loadSoon(); },
        RESUMED() { this.loadSoon(); },
    },

    onBeforeMessageSend(_, msg) {
        return this.cleanMessage(msg);
    },

    onBeforeMessageEdit(_cid, _mid, msg) {
        return this.cleanMessage(msg);
    },

    async load() {
        if (loading) return;   // one that is under way counts, also after off and on
        loading = true;
        last = now();
        let rules: RuleSet[] | undefined;
        try {
            const res = await fetch(CLEAR_URLS_JSON_URL);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            rules = rulesFrom(await res.json());
        } catch (e) { logger.warn("could not load the rules:", e); }
        loading = false;
        clearTimeout(timer);   // of a start since then
        timer = undefined;
        if (!running) return;   // switched off meanwhile
        if (rules) {
            this.rules = rules;
            loaded = true;
            logger.info(`rules loaded, ${rules.length} providers`);
        } else {
            timer = setTimeout(() => this.load(), pause);
            pause = Math.min(pause * 2, LONGEST);
        }
        (globalThis as any).__cinder.uiSchedule?.();   // the line in the settings
    },

    // The internet seems to be there again.
    loadSoon() {
        if (running && !loaded && now() - last >= SOON) this.load();
    },

    replacer(match: string) {
        // Parse URL without throwing errors
        try {
            var url = new URL(match);
        } catch (error) {
            // Don't modify anything if we can't parse the URL
            return match;
        }

        // Cheap way to check if there are any search params
        if (url.searchParams.entries().next().done) return match;

        const before = url.href, site = siteOf(url);
        let broken = false;
        // Check rules for each provider that matches
        this.rules.forEach(({ urlPattern, exceptions, rawRules, rules }) => {
            if (!urlPattern.test(url.href) || exceptions?.some(ex => ex.test(url.href))) return;

            const toDelete: string[] = [];

            if (rules) {
                // Add matched params to delete list
                url.searchParams.forEach((_, param) => {
                    if (rules.some(rule => rule.test(param))) {
                        toDelete.push(param);
                    }
                });
            }

            // Delete matched params from list
            toDelete.forEach(param => url.searchParams.delete(param));

            // Match and remove any raw rules
            let cleanedUrl = url.href;
            rawRules?.forEach(rawRule => {
                cleanedUrl = cleanedUrl.replace(rawRule, "");
            });
            const cleaned = URL.canParse(cleanedUrl) ? new URL(cleanedUrl) : null;
            if (cleaned) url = cleaned; else broken = true;
        });

        // Cinder: a cleaned link goes to the same site, or it stays as it was typed.
        if (broken || siteOf(url) !== site) return match;

        // Nothing to remove: the link stays as it was typed, in whatever form.
        return url.href === before ? match : url.toString();
    },

    cleanMessage(msg: MessageObject) {
        // Only run on messages that contain URLs
        if (/http(s)?:\/\//.test(msg.content)) {
            this.loadSoon();
            if (!loaded) return;   // exactly as typed
            msg.content = msg.content.replace(
                /(https?:\/\/[^\s<]+[^<.,:;"'>)|\]\s])/g,
                match => this.replacer(match)
            );
        }
    },
});
