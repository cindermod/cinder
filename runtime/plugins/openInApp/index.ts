/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's OpenInApp (Devs.Ven, Devs.surgedevs).
 * Vencord patches Discord's link handler; Cinder sees every link Phoenix opens (onOpenLink) and
 * hands matching ones to the app instead of the browser. Short links (spotify.link, s.team) are
 * resolved first, as Vencord's native resolveRedirect does: HEAD requests that don't follow
 * redirects, only to those two hosts, at most 5 hops and 3 s in all, https only. Then the app link
 * opens, or the link it led to in the browser; on any failure (macOS has no manual redirects) the
 * original link opens, so a click is never lost.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType, SettingsDefinition } from "@utils/types";
import { Logger } from "@utils/Logger";
import { showToast } from "@webpack/common";

interface URLReplacementRule {
    match: RegExp;
    replace: (...matches: string[]) => string;
    displayName?: string;
    description: string;
    shortlinkMatch?: RegExp;
    accountViewReplace?: (userId: string) => string;
}

const UrlReplacementRules: Record<string, URLReplacementRule> = {
    spotify: {
        match: /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?(track|album|artist|playlist|user|episode|prerelease)\/(.+)(?:\?.+?)?$/,
        replace: (_, type, id) => `spotify://${type}/${id}`,
        description: "Open Spotify links in the Spotify app",
        shortlinkMatch: /^https:\/\/spotify\.link\/.+$/,
        accountViewReplace: userId => `spotify:user:${userId}`,
    },
    steam: {
        match: /^https:\/\/(steamcommunity\.com|(?:help|store)\.steampowered\.com)\/.+$/,
        replace: match => `steam://openurl/${match}`,
        description: "Open Steam links in the Steam app",
        shortlinkMatch: /^https:\/\/s.team\/.+$/,
        accountViewReplace: userId => `steam://openurl/https://steamcommunity.com/profiles/${userId}`,
    },
    epic: {
        match: /^https:\/\/store\.epicgames\.com\/(.+)$/,
        replace: (_, id) => `com.epicgames.launcher://store/${id}`,
        description: "Open Epic Games links in the Epic Games Launcher",
    },
    tidal: {
        match: /^https:\/\/(?:listen\.)?tidal\.com\/(?:browse\/)?(track|album|artist|playlist|user|video|mix)\/([a-f0-9-]+).*/,
        replace: (_, type, id) => `tidal://${type}/${id}`,
        description: "Open Tidal links in the Tidal app",
    },
    itunes: {
        match: /^https:\/\/(?:geo\.)?music\.apple\.com\/([a-z]{2}\/)?(album|artist|playlist|song|curator)\/([^/?#]+)\/?([^/?#]+)?(\?[^#]*)?(?:#.*)?$/,
        // The link's own country, as what is in one may be missing in another, and the song it points to in an album (?i=).
        replace: (_, country, type, name, id, query) => {
            const song = /[?&]i=(\d+)/.exec(query ?? "")?.[1];
            return `itunes://music.apple.com/${country ?? "us/"}${type}/${name}${id ? `/${id}` : ""}${song ? `?i=${song}` : ""}`;
        },
        displayName: "iTunes",
        description: "Open Apple Music links in the iTunes app"
    },
};

const logger = new Logger("OpenInApp");

// Vencord's native.ts: only these short links are resolved.
const validRedirectUrls = /^https:\/\/(spotify\.link|s\.team)\/.+$/;
const MAX_HOPS = 5, RESOLVE_MS = 3000;

// Where a short link leads, by HEAD requests that don't follow redirects. Stops at the first URL that
// is not a short link. Throws on a non-https hop, too many hops, an error or the time limit.
export async function resolveRedirect(url: string): Promise<string> {
    let timer: any;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), RESOLVE_MS); });
    const follow = async () => {
        let cur = url;
        for (let hop = 0; validRedirectUrls.test(cur); hop++) {
            if (hop === MAX_HOPS) throw new Error("too many redirects");
            const res = await fetch(cur, { method: "HEAD", redirect: "manual" });
            const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
            if (!location) return cur;
            const next = new URL(location, cur).href;
            if (!next.startsWith("https://")) throw new Error("redirect to a non-https link");
            cur = next;
        }
        return cur;
    };
    try {
        return await Promise.race([follow(), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

// The app link for url by the enabled rules (Vencord's handleLink), or undefined.
function appLink(url: string) {
    for (const [key, rule] of Object.entries(UrlReplacementRules)) {
        if (!pluginSettings.store[key] || !rule.match.test(url)) continue;
        return url.replace(rule.match, rule.replace as any);
    }
}

async function openShortLink(url: string) {
    let target = url;
    try {
        const resolved = await resolveRedirect(url);
        const app = appLink(resolved);
        if (app) showToast("Opened link in native app");
        target = app ?? resolved;
    } catch (e: any) {
        logger.warn("could not resolve a short link:", e);
    }
    open(target);
}

const pluginSettings = definePluginSettings(
    Object.entries(UrlReplacementRules).reduce((acc, [key, rule]) => {
        acc[key] = {
            type: OptionType.BOOLEAN,
            displayName: rule.displayName,
            description: rule.description,
            default: true,
        };
        return acc;
    }, {} as SettingsDefinition)
);

export default definePlugin({
    name: "OpenInApp",
    description: "Open links in their respective apps instead of your browser",
    tags: ["Utility"],
    authors: [Devs.Ven, Devs.surgedevs],
    privacy: [
        { text: "Asks Spotify or Steam where a short link leads when you open it.",
          contacts: ["spotify.link", "s.team"] },
    ],
    security: [],
    settings: pluginSettings,

    onOpenLink(url: string) {
        for (const [key, rule] of Object.entries(UrlReplacementRules)) {
            if (!pluginSettings.store[key]) continue;
            // A short link: resolved, then opened by openShortLink; Phoenix opens nothing now.
            if (rule.shortlinkMatch?.test(url) && validRedirectUrls.test(url)) {
                openShortLink(url);
                return false;
            }
            if (!rule.match.test(url)) continue;
            showToast("Opened link in native app");
            return url.replace(rule.match, rule.replace as any);
        }
    },
});
