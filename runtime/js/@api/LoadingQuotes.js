/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder extension (Vencord's LoadingQuotes patches the webpack module holding the quote list
// instead): the quotes on Phoenix's connecting screen, the "Did you know" tip shown while Discord
// starts or reconnects. Windows only (core/loading_quotes.cpp hooks Phoenix's tip function).
//
//   setLoadingQuotes(id, quotes, { discord })  the quotes of source `id` (use your plugin's name);
//                                              discord: true keeps Discord's own tips in the draw.
//                                              True when this build shows them.
//   removeLoadingQuotes(id)                    takes them away again (in your plugin's stop()).
//   loadingQuotesSupported()                   whether this build shows them at all.
//   loadingQuotesPlatformSupported()           whether this platform can (Windows only for now).
//
// The screen picks one quote out of every source's together (and Discord's tips, if a source keeps
// them). The quotes are saved in settings.json, so the next start shows them before the plugins
// run: then only those of sources named after a plugin that is on are used. Quotes are plain text,
// up to 1000 bytes each and 1000 in all.
const N = globalThis.__native;

const C = globalThis.__cinder;
// Keep earlier providers of an id until the file that supplied them goes
// away. A new copy can fail after setting its quotes, before start().
const sources = new Map();
const keyOf = (source, id) => JSON.stringify([source, id]);

function drop(source, id) {
    let changed = false;
    for (const [key, entry] of sources) {
        if (id !== undefined && entry.id !== id) continue;
        if (C.registeredBy(entry.source, source)) { sources.delete(key); changed = true; }
    }
    if (changed) push();
}
C.removed.add(name => drop(name));

function push() {
    const all = {};
    for (const { id, value } of sources.values()) all[id] = value;
    return !!N.loadingQuotes?.(JSON.stringify(all));
}

export function setLoadingQuotes(id, quotes, { discord = false } = {}) {
    if (typeof id !== "string" || !id) throw new TypeError("setLoadingQuotes: id must be a non-empty string");
    const list = (Array.isArray(quotes) ? quotes : []).filter(q => typeof q === "string" && q.length > 0);
    const source = C.registrationSource(), key = keyOf(source, id);
    sources.delete(key);   // last provider wins
    sources.set(key, { source, id, value: { quotes: list, discord: !!discord } });
    return push();
}

export function removeLoadingQuotes(id) {
    if (typeof id === "string") drop(C.registrationSource(), id);
}

export function loadingQuotesSupported() {
    return !!N.loadingQuotes?.();
}

export function loadingQuotesPlatformSupported() {
    return !!N.loadingQuotesPlatform?.();
}
