/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterSearch (Devs.theo). Vencord adds its filters to Discord's search
 * tokenizer and autocomplete. Phoenix's search box can't be patched, so the filters are typed as
 * text instead ("hello repliedToUserId:123456789012345678 includeNsfw:true") and taken out of the
 * search request on its way to Discord: each one found in the `content` parameter is removed from
 * it and sent as its own parameter (`replied_to_user_id=...`), as Discord's own client sends it.
 * Filter names are Vencord's and, as there, match in any case. Not ported: the autocomplete entries.
 * Not on macOS (the request URL is rewritten through core/http.cpp's "url" handlers).
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

interface Filter {
    /** typed before the colon: "includeNsfw" */
    key: string;
    /** the request parameter: "include_nsfw" */
    queryKey: string;
    /** the value after the colon (and optional spaces), at the start of the rest of the text */
    answer: RegExp;
    parse(value: string): string;
    /** one value (a later one replaces it), or added again for every match (Vencord's Set) */
    single?: boolean;
}

const BOOL = /^\s*(true|false)(?=\s|$)/i;
const WORD = /^\s*[^\s]+/;
const SLOP = /^\s*(?:[0-9]|[1-9][0-9]|100)(?=\s|$)/;   // 0-100
const ID = /^\s*\d{17,20}(?=\s|$)/;

const trimmed = (v: string) => v.trim();
const bool = (v: string) => String(v.trim().toLowerCase() === "true");
const num = (v: string) => String(Number(v.trim()));

function makeFilter(key: string, answer: RegExp, parse: (v: string) => string, single = false): Filter {
    return { key, queryKey: key.replace(/([A-Z])/g, "_$1").toLowerCase(), answer, parse, single };
}

export const filters: Filter[] = [
    makeFilter("includeNsfw", BOOL, bool, true),
    makeFilter("repliedToMessageId", ID, trimmed),
    makeFilter("repliedToUserId", ID, trimmed),
    makeFilter("mentionsRoleId", ID, trimmed),
    makeFilter("mentionEveryone", BOOL, bool, true),
    makeFilter("embedType", WORD, trimmed),
    makeFilter("embedProvider", WORD, trimmed),
    makeFilter("commandId", ID, trimmed),
    makeFilter("commandName", WORD, trimmed),
    makeFilter("slop", SLOP, num, true),
];

const byKey = new Map(filters.map(f => [f.key.toLowerCase(), f]));
// A filter's name at the start of the text or after a space, then its colon.
const TOKEN = new RegExp(`(^|\\s)(${filters.map(f => f.key).join("|")}):`, "gi");

/**
 * Takes the filters out of a search text: the text left and the [parameter, value] pairs in the
 * order they were typed. A filter name with no valid value after it stays in the text, as Discord's
 * search leaves text it does not know.
 */
export function extractFilters(content: string): { content: string; params: [string, string][]; } {
    const params: [string, string][] = [];
    let out = "", at = 0;
    TOKEN.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = TOKEN.exec(content));) {
        const filter = byKey.get(m[2].toLowerCase())!;
        const valueAt = m.index + m[0].length;
        const value = filter.answer.exec(content.slice(valueAt));
        if (!value) continue;
        params.push([filter.queryKey, filter.parse(value[0])]);
        out += content.slice(at, m.index + m[1].length);
        at = valueAt + value[0].length;
        TOKEN.lastIndex = at;
    }
    out += content.slice(at);
    return { content: out.replace(/\s+/g, " ").trim(), params };
}

/** The search request's new URL, or undefined when its text has no filter. */
export function rewriteSearch(url: string): string | undefined {
    const q = url.indexOf("?");
    if (q === -1) return;
    const query = new URLSearchParams(url.slice(q + 1));
    const content = query.get("content");
    if (!content) return;
    const found = extractFilters(content);
    if (!found.params.length) return;
    if (found.content) query.set("content", found.content);
    else query.delete("content");
    for (const [key, value] of found.params) {
        if (filters.find(f => f.queryKey === key)!.single) query.set(key, value);
        else if (!query.getAll(key).includes(value)) query.append(key, value);
    }
    return url.slice(0, q) + "?" + query.toString();
}

export default definePlugin({
    name: "BetterSearch",
    authors: [Devs.theo],
    privacy: [],
    security: [],
    description: "Allows you to use channel message search options that aren't normally available",

    // Server search and DM / channel search (Phoenix sends both as GETs with the query).
    httpUrl: {
        "GET /guilds/:id/messages/search": rewriteSearch,
        "GET /channels/:id/messages/search": rewriteSearch,
    },
});
