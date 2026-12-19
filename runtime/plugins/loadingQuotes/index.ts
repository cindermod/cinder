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
 * On Cinder: Phoenix has no separate event (Halloween, ...) quotes; replaceEvents is kept but
 * changes nothing, every tip is replaced.
 */

import { loadingQuotesPlatformSupported, removeLoadingQuotes, setLoadingQuotes } from "@api/LoadingQuotes";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

import presetQuotesText from "./quotes";

const presetQuotes = presetQuotesText.split("\n").map(quote => /^\s*[^#\s]/.test(quote) && quote.trim()).filter(Boolean) as string[];
const noQuotesQuote = "Did you really disable all loading quotes? What a buffoon you are...";

const logger = new Logger("LoadingQuotes");
let running = false;

// The pool as Vencord's mutateQuotes makes it, minus Discord's own (kept natively: discord flag).
export function quotePool(s: { enableDiscordPresetQuotes: boolean; enablePluginPresetQuotes: boolean; additionalQuotes: string; additionalQuotesDelimiter: string; }) {
    const quotes: string[] = [];
    if (s.enablePluginPresetQuotes) quotes.push(...presetQuotes);
    quotes.push(...(s.additionalQuotes ?? "").split(s.additionalQuotesDelimiter || "|").filter(Boolean));
    if (!quotes.length && !s.enableDiscordPresetQuotes) quotes.push(noQuotesQuote);
    return { quotes, discord: !!s.enableDiscordPresetQuotes };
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

const settings = definePluginSettings({
    replaceEvents: {
        description: "Should this plugin also apply during events with special event themed quotes? (e.g. Halloween) (on Cinder: Phoenix has no event quotes, every tip is replaced)",
        type: OptionType.BOOLEAN,
        default: true
    },
    enablePluginPresetQuotes: {
        description: "Enable the quotes preset by this plugin",
        type: OptionType.BOOLEAN,
        default: true,
        onChange: apply
    },
    enableDiscordPresetQuotes: {
        description: "Enable Discord's preset quotes (including event quotes, during events)",
        type: OptionType.BOOLEAN,
        default: false,
        onChange: apply
    },
    additionalQuotes: {
        description: "Additional custom quotes to possibly appear, separated by the below delimiter",
        type: OptionType.STRING,
        default: "",
        multiline: true,
        onChange: apply
    },
    additionalQuotesDelimiter: {
        description: "Delimiter for additional quotes",
        type: OptionType.STRING,
        default: "|",
        onChange: apply
    },
});

export default definePlugin({
    name: "LoadingQuotes",
    description: "Replace Discords loading quotes",
    tags: ["Appearance", "Fun", "Customisation"],
    authors: [Devs.Ven, Devs.KraXen72, Devs.UlyssesZhan],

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
