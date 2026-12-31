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

// Cinder: Vencord patches Discord's GIF picker store to ask Tenor or Giphy instead of Discord's
// /gifs routes (Klipy). Phoenix's picker has no store to patch, so its own /gifs responses are
// replaced: the handler asks the provider and waits for it (as MessageEvents waits for async
// listeners) for up to 4 seconds, or on a host that can't wait (a phone) answers later; if the
// provider fails or is too slow, Discord's Klipy results
// stay. The media format and locale come from Phoenix's request (a format asked for is the one
// handed back; Phoenix asks for mp4 and plays search tiles as video, the preview too). Not on
// Cinder: the provider selector in the picker (only in the plugin's settings). The /tenor command
// is in command.tsx.

import { definePluginSettings, migratePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { hostHas } from "cinder/host";

import { dismissResults, resultSession, tenorCommand, watchLogin } from "./command";
import * as GiphyProvider from "./giphy";
import * as TenorProvider from "./tenor";

let unsubscribe: (() => void) | undefined;

export interface DiscordGif {
    id: string;
    title: string;
    url: string;
    src: string;
    gif_src: string;
    width: number;
    height: number;
    preview: string;
}

export interface TrendingCategoriesData {
    trendingCategories: Record<"name" | "src", string>[];
    trendingGIFPreview: { src: string; };
}

const logger = new Logger("GifProviderSwitcher");
const N = (globalThis as any).__native;
const WAIT_MS = 4000;

let cachedCategories: { session: object; locale: string; data: TrendingCategoriesData; } | null = null;

const settings = definePluginSettings({
    provider: {
        type: OptionType.SELECT,
        description: "Provider for the GIF picker. The /tenor command uses Giphy when selected and Tenor otherwise.",
        options: [
            { label: "Tenor", value: "tenor", default: true },
            { label: "Giphy", value: "giphy" },
            { label: "Klipy", value: "klipy" },
        ] as const,
        onChange: () => { cachedCategories = null; dismissResults(); }
    }
});

const providers = { tenor: TenorProvider, giphy: GiphyProvider };
const provider = () => settings.store.provider === "klipy" ? null : providers[settings.store.provider as "tenor" | "giphy"];

let locale = "en-US";   // the last one Phoenix asked with

function params(path: string) {
    const q = path.indexOf("?");
    const p = new URLSearchParams(q < 0 ? "" : path.slice(q + 1));
    locale = p.get("locale") || locale;
    return {
        get: (k: string) => p.get(k) ?? "",
        mediaFormat: p.get("media_format") ?? "",
        locale: p.get("locale") || "en-US",
        limit: Math.max(1, Math.min(100, Number(p.get("limit")) || 50)),
    };
}

/**
 * What Phoenix gets instead of Discord's answer to a /gifs request, or undefined to keep Discord's.
 * `route` is "METHOD /path" without the query, `path` has it.
 */
const formatsSeen = new Set<string>();

export async function replacement(route: string, path: string, body: any): Promise<any> {
    const p = provider();
    if (!p) return undefined;
    const session = resultSession();
    const current = () => session === resultSession() && p === provider();
    const q = params(path);
    if (!formatsSeen.has(q.mediaFormat)) {
        formatsSeen.add(q.mediaFormat);
        logger.info(`Phoenix asks for GIFs as "${q.mediaFormat || "(no media_format)"}"`);
    }
    switch (route) {
        case "GET /gifs/search": {
            // No search text seen (it is not in the path Cinder gets): Discord's results stay.
            const query = q.get("q");
            const results = query && await p.search(query, q.limit, q.mediaFormat, q.locale);
            return query && current() ? results : undefined;
        }
        case "GET /gifs/suggest": {
            const query = q.get("q");
            const results = query && await p.searchSuggestions(query, q.locale);
            return query && current() ? results : undefined;
        }
        case "GET /gifs/trending-gifs": {
            const results = await p.getTrending(q.limit, q.mediaFormat, q.locale);
            return current() ? results : undefined;
        }
        case "GET /gifs/trending": {
            if (cachedCategories?.session !== session || cachedCategories.locale !== q.locale) {
                const data = await p.getCategories(q.locale);
                if (!data || !current()) return undefined;
                cachedCategories = { session, locale: q.locale, data };
            }
            const { trendingCategories, trendingGIFPreview } = cachedCategories.data;
            const first = Array.isArray(body?.gifs) && body.gifs[0] ? body.gifs[0] : {};
            return {
                ...(body && typeof body === "object" ? body : {}),
                categories: trendingCategories,
                gifs: [{ ...first, src: trendingGIFPreview.src, gif_src: trendingGIFPreview.src, preview: trendingGIFPreview.src }],
            };
        }
    }
    return undefined;
}

// Waits for a promise inside a REST handler: Phoenix's request waits meanwhile (__native.waitIO
// runs Cinder's network callbacks). Undefined when it fails or takes longer than `ms`.
function wait<T>(promise: Promise<T>, ms = WAIT_MS): T | undefined {
    let out: T | undefined, done = false;
    promise.then(r => { out = r; done = true; }, () => { done = true; logger.warn("the provider can't be reached, or its answer makes no sense: Discord's results stay"); });
    N.runJobs?.();
    const clock = () => N.now?.() ?? Date.now();
    const until = clock() + ms;
    while (!done && clock() < until) N.waitIO(50);
    if (!done) logger.warn(`provider did not answer within ${ms / 1000} s; keeping Discord's results`);
    return out;
}

// Only the kind of search goes into the log, once: never what was searched for or found.
const logged = new Set<string>();

// Where the host can't wait inside the request (a phone), the answer comes later: the promise goes
// to Cinder (js/cinder.js httpBody), which answers when it is done, Discord's results after 4.5 s.
function handle(body: any, req: { route: string, path: string, method: string; }) {
    const route = `${req.method} ${req.route}`;
    const told = (out: any) => {
        if (!logged.has(route)) {
            logged.add(route);
            logger.info(`${route}: ${out === undefined ? "Discord's results" : settings.store.provider}`);
        }
        return out;
    };
    const asked = replacement(route, req.path, body);
    if (hostHas("wait")) return told(wait(asked));
    return asked.then(told, () => { logger.warn("provider request failed"); return undefined; });
}

migratePluginSettings("GifProviderSwitcher", "TenorGifSearch");
export default definePlugin({
    name: "GifProviderSwitcher",
    description: "Allows you to use Tenor or Giphy GIF search instead of Klipy",
    authors: [Devs.Lunascape, Devs.Ven],
    uses: ["image.paint"],
    privacy: [
        { text: "Loads the GIF picker from Tenor or Giphy, and sends them your searches and which GIF you pick.",
          contacts: ["api.tenor.com", "api.giphy.com"] },
    ],
    security: [],
    settings,

    // Klipy is Discord's own and has no search a plugin can ask for a command, so that is Tenor's.
    commands: [tenorCommand(() => settings.store.provider === "giphy"
        ? { provider: GiphyProvider, name: "Giphy", locale }
        : { provider: TenorProvider, name: "Tenor", locale })],

    httpResponse: {
        "GET /gifs/search": handle,
        "GET /gifs/suggest": handle,
        "GET /gifs/trending": handle,
        "GET /gifs/trending-gifs": handle,
    },

    // Vencord keeps Discord from hearing about the pick and tells the provider instead. Requests
    // can't be dropped here, so Discord still gets it (for a GIF it doesn't know); Tenor is told too.
    httpRequest: {
        "POST /gifs/select"(body: any, req: { path: string; }) {
            const p = provider();
            if (p && body?.id) p.registerShare(String(body.id), String(body.q ?? ""), params(req.path).locale).catch(() => { });
        },
    },

    start() {
        unsubscribe = watchLogin();
    },

    flux: {
        READY: dismissResults,
        RESUMED: dismissResults,
    },

    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        cachedCategories = null;
    },
});
