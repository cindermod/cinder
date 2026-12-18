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

// Vencord: src/plugins/gifProviderSwitcher/tenor.ts. Cinder: the media format and locale come from
// Phoenix's own request (its media_format and locale) instead of GIFPickerViewStore and LocaleStore.

import type { DiscordGif, TrendingCategoriesData } from ".";

// API key is taken from the GBoard app on iOS
const TENOR_KEY = "3Z0688EVWYKH";

interface TenorMedia { url: string; preview: string; dims: [number, number]; }
interface TenorResult { id: string; title: string; h1_title: string; media: Array<Record<string, TenorMedia>>; itemurl: string; }
interface TenorCategoryTag { searchterm: string; image: string; }

async function fetchApi<TResult>(path: string, locale: string, params: Record<string, string>) {
    const url = `https://api.tenor.com/v1${path}?` + new URLSearchParams({
        key: TENOR_KEY,
        locale: locale.replace("-", "_").toLowerCase(),
        ...params
    });
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GET ${path}: Tenor API request failed with status ${res.status}`);
    return res.json() as Promise<TResult>;
}

async function fetchTenorResults(path: string, locale: string, limit: number, extra: Record<string, string> = {}) {
    const pageSize = Math.min(limit, 50);
    const items: TenorResult[] = [];
    const seen = new Set<string>();
    let pos = "";
    while (items.length < limit) {
        const params: Record<string, string> = { ...extra, limit: String(Math.min(limit - items.length, pageSize)) };
        if (pos) params.pos = pos;
        const { next, results: page } = await fetchApi<{ next?: string; results: TenorResult[]; }>(path, locale, params);
        if (!page?.length) break;
        const previousLength = items.length;
        for (const item of page) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            items.push(item);
            if (items.length >= limit) break;
        }
        if (items.length === previousLength) break;
        if (!next || next === pos) break;
        pos = next;
    }
    return items;
}

// The Tenor format for the one asked for (media_format). Vencord picks webp for "tinywebp" and
// tinywebm otherwise; this follows the request (Tenor only has "webp", not "tinywebp"). Phoenix asks
// for mp4 and plays search tiles as video; without a format, tinymp4 too.
export function tenorFormat(mediaFormat: string) {
    const f = mediaFormat.toLowerCase();
    if (f.includes("webp")) return "webp";
    if (f.includes("webm")) return "tinywebm";
    if (f.includes("gif")) return "tinygif";
    return "tinymp4";
}

function toDiscordGif(item: TenorResult, mediaFormat: string): DiscordGif | null {
    const media = item.media?.[0] ?? {};
    const { gif } = media;
    const asked = tenorFormat(mediaFormat);
    const mediaItem = media[asked] ?? media.tinygif ?? gif;
    const video = !!media[asked] && /mp4|webm/.test(asked);
    const { title, h1_title, id, itemurl } = item;
    if (!gif || !mediaItem) return null;
    return {
        id,
        title: title || h1_title,
        url: itemurl,
        gif_src: gif.url,
        src: mediaItem.url,
        width: mediaItem.dims[0],
        height: mediaItem.dims[1],
        // A video's preview is the video, as in Discord's answer (Phoenix plays it); else the still.
        preview: video ? mediaItem.url : mediaItem.preview
    };
}

const mapToDiscordGifs = (items: TenorResult[], mediaFormat: string) =>
    items.map(i => toDiscordGif(i, mediaFormat)).filter((g): g is DiscordGif => g != null);

export const search = (q: string, limit: number, mediaFormat: string, locale: string) =>
    fetchTenorResults("/search", locale, limit, { q }).then(i => mapToDiscordGifs(i, mediaFormat));
export const searchSuggestions = (q: string, locale: string) =>
    fetchApi<{ results?: string[]; }>("/search_suggestions", locale, { q, limit: "5" }).then(res => res.results ?? []);
export const getTrending = (limit: number, mediaFormat: string, locale: string) =>
    fetchTenorResults("/trending", locale, limit).then(i => mapToDiscordGifs(i, mediaFormat));
export const registerShare = (id: string, q: string, locale: string) => fetchApi("/registershare", locale, { id, q });

export async function getCategories(locale: string): Promise<TrendingCategoriesData | null> {
    const res = await fetchApi<{ tags?: TenorCategoryTag[]; }>("/categories", locale, { type: "featured" }).catch(() => null);
    if (!res?.tags?.length) return null;
    return {
        trendingCategories: res.tags.map(t => ({ name: t.searchterm, src: t.image })),
        trendingGIFPreview: { src: res.tags[0].image }
    };
}
