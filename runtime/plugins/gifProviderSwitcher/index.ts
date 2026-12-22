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
// Cinder: the provider selector in the picker (only in the plugin's settings) and the /tenor
// command.

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { hostHas } from "cinder/host";

import * as GiphyProvider from "./giphy";
import * as TenorProvider from "./tenor";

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

let cachedCategories: TrendingCategoriesData | null = null;

const settings = definePluginSettings({
    provider: {
        type: OptionType.SELECT,
        description: "The provider to use. You can also change this directly in the GIF picker",
        options: [
            { label: "Tenor", value: "tenor", default: true },
            { label: "Giphy", value: "giphy" },
            { label: "Klipy", value: "klipy" },
        ] as const,
        onChange: () => { cachedCategories = null; }
    }
});

const providers = { tenor: TenorProvider, giphy: GiphyProvider };
const provider = () => settings.store.provider === "klipy" ? null : providers[settings.store.provider as "tenor" | "giphy"];

function params(path: string) {
    const q = path.indexOf("?");
    const p = new URLSearchParams(q < 0 ? "" : path.slice(q + 1));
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
    const q = params(path);
    if (!formatsSeen.has(q.mediaFormat)) {
        formatsSeen.add(q.mediaFormat);
        logger.info(`Phoenix asks for GIFs as "${q.mediaFormat || "(no media_format)"}"`);
    }
    switch (route) {
        case "GET /gifs/search": {
            // No search text seen (it is not in the path Cinder gets): Discord's results stay.
            const query = q.get("q");
            return query ? p.search(query, q.limit, q.mediaFormat, q.locale) : undefined;
        }
        case "GET /gifs/suggest": {
            const query = q.get("q");
            return query ? p.searchSuggestions(query, q.locale) : undefined;
        }
        case "GET /gifs/trending-gifs":
            return p.getTrending(q.limit, q.mediaFormat, q.locale);
        case "GET /gifs/trending": {
            cachedCategories ??= await p.getCategories(q.locale);
            if (!cachedCategories) return undefined;
            const { trendingCategories, trendingGIFPreview } = cachedCategories;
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
    promise.then(r => { out = r; done = true; }, e => { done = true; logger.warn("provider request failed", e); });
    N.runJobs?.();
    const clock = () => N.now?.() ?? Date.now();
    const until = clock() + ms;
    while (!done && clock() < until) N.waitIO(50);
    if (!done) logger.warn(`provider did not answer within ${ms / 1000} s; keeping Discord's results`);
    return out;
}

// The shape of an answer, for the log: its type and keys, and the first GIF's keys and links.
export function describe(v: any): string {
    const cut = (x: any) => JSON.stringify(x)?.slice(0, 160);
    const item = (g: any) => g && typeof g === "object"
        ? `first {${Object.keys(g).join(", ")}} src=${cut(g.src)} gif_src=${cut(g.gif_src)} preview=${cut(g.preview)} width=${cut(g.width)} height=${cut(g.height)}`
        : `first ${cut(g)}`;
    if (Array.isArray(v)) return `array(${v.length})${v.length ? " " + item(v[0]) : ""}`;
    if (v && typeof v === "object") {
        const list = Object.keys(v).find(k => Array.isArray(v[k]) && v[k].length && typeof v[k][0] === "object");
        return `object {${Object.keys(v).join(", ")}}${list ? ` ${list}[${v[list].length}] ${item(v[list][0])}` : ""}`;
    }
    return cut(v) ?? "undefined";
}

const described = new Set<string>();

// Where the host can't wait inside the request (a phone), the answer comes later: the promise goes
// to Cinder (js/cinder.js httpBody), which answers when it is done, Discord's results after 4.5 s.
function handle(body: any, req: { route: string, path: string, method: string; }) {
    const route = `${req.method} ${req.route}`;
    const told = (out: any) => {
        // What somebody searched for, and what was found, only goes into the log of a desktop.
        if (hostHas("wait") && !described.has(route)) {
            described.add(route);
            logger.info(`${route} path: ${req.path}`);
            logger.info(`${route} Discord's: ${describe(body)}`);
            if (out !== undefined) logger.info(`${route} ${settings.store.provider}'s: ${describe(out)}`);
        }
        return out;
    };
    const asked = replacement(route, req.path, body);
    if (hostHas("wait")) return told(wait(asked));
    return asked.then(told, e => { logger.warn("provider request failed", e); return undefined; });
}

export default definePlugin({
    name: "GifProviderSwitcher",
    description: "Allows you to use Tenor or Giphy GIF search instead of Klipy",
    authors: [Devs.Lunascape, Devs.Ven],
    settings,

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

    stop() {
        cachedCategories = null;
    },
});
