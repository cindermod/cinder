/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's LoadingQuotes (Devs.Ven, Devs.KraXen72, Devs.UlyssesZhan). Vencord
 * patches the quote list in Discord's loading screen module; Phoenix builds its connecting-screen
 * tip natively, so the quotes go there through @api/LoadingQuotes (core/loading_quotes.cpp, Windows
 * only). The pool is the same as Vencord's: its preset quotes, your own, and Discord's own tips if
 * you keep them. They are saved for the next start, so the first connecting screen has them too.
 * Phoenix has no separate quotes for events (Halloween, ...), so Vencord's setting for those (replaceEvents)
 * isn't here: every tip is replaced.
 */

import { loadingQuotesPlatformSupported, removeLoadingQuotes, setLoadingQuotes } from "@api/LoadingQuotes";
import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

import presetQuotesText from "./quotes";

const presetQuotes = presetQuotesText.split("\n").map(quote => /^\s*[^#\s]/.test(quote) && quote.trim()).filter(Boolean) as string[];
const noQuotesQuote = "Did you really disable all loading quotes? What a buffoon you are...";

const logger = new Logger("LoadingQuotes");
let running = false;

// The pool as Vencord's mutateQuotes makes it, minus Discord's own (kept natively: discord flag).
interface QuoteSettings {
    enableDiscordPresetQuotes: boolean;
    enablePluginPresetQuotes: boolean;
    additionalQuotes: string;
    additionalQuotesDelimiter: string;
}

function configuredQuotes(s: QuoteSettings) {
    const quotes: string[] = [];
    if (s.enablePluginPresetQuotes) quotes.push(...presetQuotes);
    for (const q of (s.additionalQuotes ?? "").split(s.additionalQuotesDelimiter || "|")) if (q) quotes.push(q);
    return { quotes, discord: !!s.enableDiscordPresetQuotes };
}

export function quotePool(s: QuoteSettings) {
    const pool = configuredQuotes(s);
    if (!pool.quotes.length && !pool.discord) pool.quotes.push(noQuotesQuote);
    return pool;
}

function apply() {
    if (!running) return;
    try {
        const { quotes, discord } = quotePool(settings.store);
        if (setLoadingQuotes("LoadingQuotes", quotes, { discord })) return;
        if (!loadingQuotesPlatformSupported())
            logger.warn("Loading screen quotes are Windows only for now: no quotes shown");
        else
            logger.warn("Phoenix's connecting screen tips are not found on this Discord build: no quotes shown");
    } catch (e) {
        logger.error("Failed to mutate quotes", e);
    }
}

// Mirror the native pool's limits without cutting multibyte text or rewriting the setting.
function QuoteLimits() {
    const config = settings.store;
    const messages: string[] = [];
    if (!config.additionalQuotesDelimiter) messages.push("An empty delimiter uses | between quotes.");
    const { quotes, discord } = configuredQuotes(config);
    if (!discord && !quotes.length) {
        messages.push("With no quotes selected, Cinder shows a fallback quote.");
    }

    let usable = 0, tooLong = false;
    const encoder = new TextEncoder();
    for (const q of quotes) {
        // A UTF-16 code unit needs at most three UTF-8 bytes.
        if (q.length > 1000 || (q.length > 333 && encoder.encode(q).length > 1000)) tooLong = true;
        else ++usable;
        if (tooLong && usable > 1000) break;
    }
    if (tooLong) messages.push("Quotes longer than 1,000 UTF-8 bytes are skipped.");
    if (tooLong && !usable && !discord) messages.push("With none left, Discord's own tips can appear.");
    if (usable > 1000) messages.push("Only the first 1,000 valid quotes across plugins can appear.");
    return messages.length ? Paragraph({ children: messages.join(" ") }) : null;
}

const settings = definePluginSettings({
    enablePluginPresetQuotes: {
        description: "Enable the quotes preset by this plugin",
        type: OptionType.BOOLEAN,
        default: true,
        onChange: apply
    },
    enableDiscordPresetQuotes: {
        description: "Include Discord's own connecting tips",
        type: OptionType.BOOLEAN,
        default: false,
        onChange: apply
    },
    additionalQuotes: {
        description: "Separate quotes with the delimiter below",
        type: OptionType.STRING,
        default: "",
        multiline: true,
        onChange: apply
    },
    additionalQuotesDelimiter: {
        description: "Delimiter for additional quotes (default |)",
        type: OptionType.STRING,
        default: "|",
        onChange: apply
    },
    limits: {
        type: OptionType.COMPONENT,
        component: QuoteLimits
    },
});

export default definePlugin({
    name: "LoadingQuotes",
    description: "Choose the quotes shown while Discord connects.",
    tags: ["Appearance", "Fun", "Customisation"],
    authors: [Devs.Ven, Devs.KraXen72, Devs.UlyssesZhan],
    requires: ["loading.quotes"],
    privacy: [],
    security: [],

    settings,

    start() {
        running = true;
        apply();
    },

    stop() {
        running = false;
        removeLoadingQuotes("LoadingQuotes");
    },
});
