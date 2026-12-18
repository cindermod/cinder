/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's Dearrow (Devs.Ven). Vencord looks up each YouTube embed on DeArrow when
 * it is drawn and swaps its title and thumbnail; a button on the embed switches between the two.
 * Phoenix draws embeds natively, so the lookup happens when a message with a YouTube embed arrives
 * (gateway or history), and Phoenix is handed the message again (a MESSAGE_UPDATE) with DeArrow's
 * title and thumbnail. Discord's later updates of a dearrowed message are changed the same way
 * before Phoenix sees them. The button is a message menu item ("Dearrow" / "Restore Original"),
 * shown when DeArrow has something for one of the message's embeds; "Hide button" hides it.
 */

import { addGatewayInterceptor } from "@api/Gateway";
import { updateMessage } from "@api/MessageUpdater";
import { definePluginSettings } from "@api/Settings";

// Vencord: src/plugins/gifProviderSwitcher/giphy.ts. Cinder: the media format and locale come from
// Phoenix's own request (its media_format and locale) instead of GIFPickerViewStore and LocaleStore.

import type { DiscordGif, TrendingCategoriesData } from ".";

// API key is taken from the giphy.com website
const GIPHY_KEY = "Gc7131jiJuvI7IdN0HZ1D7nh0ow5BU6g";

interface GiphyImage { url: string; width: string; height: string; mp4?: string; webp?: string; }
interface GiphyResult { id: string; title: string; url: string; images: Record<string, GiphyImage>; }
interface GiphyCategory { name: string; gif?: GiphyResult; }

const MAX_PAGE_SIZE = 50;

function getLang(locale: string) {
    const l = locale.toLowerCase();
    // Giphy accepts two-letter codes, plus zh-CN / zh-TW
    if (l.startsWith("zh")) return l.includes("tw") || l.includes("hant") ? "zh-TW" : "zh-CN";
    return l.split("-")[0];
}

async function fetchApi<TResult>(path: string, locale: string, params: Record<string, string> = {}) {
    const url = `https://api.giphy.com/v1${path}?` + new URLSearchParams({
        api_key: GIPHY_KEY,
        lang: getLang(locale),
        ...params
    });
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GET ${path}: Giphy API request failed with status ${res.status}`);
    return res.json() as Promise<TResult>;
}

async function fetchGiphyResults(path: string, locale: string, limit: number, extra: Record<string, string> = {}) {
    const pageCount = Math.ceil(limit / MAX_PAGE_SIZE);
    const pages = await Promise.all(Array.from({ length: pageCount }, (_, i) => {
        const offset = i * MAX_PAGE_SIZE;
        return fetchApi<{ data?: GiphyResult[]; }>(path, locale, {
            ...extra,
            limit: String(Math.min(MAX_PAGE_SIZE, limit - offset)),
            offset: String(offset)
        });
    }));
    // Dedupe by id (offset pagination can overlap if results shift between requests)
    const unique = new Map(pages.flatMap(p => p.data ?? []).map(item => [item.id, item]));
    return [...unique.values()].slice(0, limit);
}

// The Giphy rendition for the format asked for (media_format). Giphy has webp and mp4 but no webm
// (mp4 then, as Vencord). Phoenix asks for mp4 and plays tiles as video; without a format, mp4 too.
export function giphyFormat(mediaFormat: string): "webp" | "mp4" | "url" {
    const f = mediaFormat.toLowerCase();
    if (f.includes("webp")) return "webp";
    if (f.includes("gif")) return "url";
    return "mp4";
}

function toDiscordGif(item: GiphyResult, mediaFormat: string): DiscordGif | null {
    const { id, title, url, images } = item;
    const { original, fixed_height, fixed_height_still } = images ?? {};
    const asked = giphyFormat(mediaFormat);
    const video = asked === "mp4" && !!fixed_height?.mp4;
    const src = fixed_height?.[asked] ?? fixed_height?.url;
    if (!original?.url || !src) return null;
    return {
        id,
        title,
        url,
        gif_src: original.url,
        src,
        width: Number(fixed_height.width),
        height: Number(fixed_height.height),
        // A video's preview is the video, as in Discord's answer (Phoenix plays it); else the still.
        preview: video ? src : fixed_height_still?.url ?? original.url
    };
}

const mapToDiscordGifs = (items: GiphyResult[], mediaFormat: string) =>
    items.map(i => toDiscordGif(i, mediaFormat)).filter((g): g is DiscordGif => g != null);

export const search = (q: string, limit: number, mediaFormat: string, locale: string) =>
    fetchGiphyResults("/gifs/search", locale, limit, { q }).then(i => mapToDiscordGifs(i, mediaFormat));
export const searchSuggestions = (q: string, locale: string) =>
    fetchApi<{ data?: Array<{ name: string; }>; }>("/gifs/search/tags", locale, { q, limit: "5" }).then(res => res.data?.map(t => t.name) ?? []);
export const getTrending = (limit: number, mediaFormat: string, locale: string) =>
    fetchGiphyResults("/gifs/trending", locale, limit).then(i => mapToDiscordGifs(i, mediaFormat));

// Giphy has no registershare endpoint, and its analytics pingbacks are optional, so this is a no-op
export async function registerShare(_id: string, _q: string, _locale: string) { }

export async function getCategories(locale: string): Promise<TrendingCategoriesData | null> {
    const res = await fetchApi<{ data?: GiphyCategory[]; }>("/gifs/categories", locale).catch(() => null);
    const categories = res?.data
        ?.map(c => ({ name: c.name, src: c.gif?.images?.fixed_height?.url }))
        .filter((c): c is { name: string; src: string; } => !!c.src);
    if (!categories?.length) return null;
    return { trendingCategories: categories, trendingGIFPreview: { src: categories[0].src } };
}
