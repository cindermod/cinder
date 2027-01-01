/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/blockKeywords/index.tsx
//
// Upstream marks a message with a blocked word as from a blocked user, which Discord folds away.
// Phoenix has no such mark a plugin can set, so the message is taken out: as it arrives (then it
// doesn't ping or count as unread either) and from loaded history. Different:
// - no "ignoreBlockedMessages" setting: both of its halves happen at once here;
// - your own messages always stay: Phoenix would wait for one that never comes back;
// - an edit that brings a blocked word in is dropped, so the message stays as it was;
// - changed words count a second after the last key, for what is loaded after that;
// - whole words include non-English letters and combining marks, so "öl" and "c++" work too.
//   Literal matches use the same Unicode form on both sides. Regular expressions see the original text.

import { definePluginSettings } from "@api/Settings";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import { EquicordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { TextInput, useEffect, UserStore, useState } from "@webpack/common";

function splitPatterns(input: string): string[] {
    return input
        .replace(/\[([^\]]*)\]/g, m => m.replace(/,/g, "\x00")) // protect commas in [...]
        .replace(/\{(\d+,?\d*|,\d+)\}/g, m => m.replace(",", "\x00")) // protect commas in {n,m}
        .split(",")
        .map(s => s.replace(/\x00/g, ",").trim())
        .filter(Boolean);
}

type Pattern = { pattern: string; regex?: RegExp; error?: string; };
let made: { key: string; words: unknown; literal: boolean; patterns: Pattern[]; } | null = null;

// What is typed counts a second after the last key, or once the settings close: "c" on the way to
// "cinder" would block every message with a "c" in it.
const TYPING_MS = 1000;
let typing: any = null;

function wordsTyped() {
    clearTimeout(typing);
    typing = setTimeout(applyTyped, TYPING_MS);
}
function applyTyped() {
    clearTimeout(typing);
    typing = null;
    patterns(true);
    (globalThis as any).__cinder.uiSchedule?.();
}

// Variation selectors and the enclosing keycap are marks too. A plain heart or digit
// should still match its emoji presentation.
const wordPart = /(?![\uFE0E\uFE0F\u20E3])[\p{L}\p{M}\p{N}_]/u.source;
const literal = (text: string) => /[^\p{ASCII}]/u.test(text) ? text.normalize("NFC") : text;
const wholeWord = (word: string) => `(?<!${wordPart})${literal(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${wordPart})`;

// The settings' patterns, made again only when a setting changed. now: other words count at once.
function patterns(now = false): Pattern[] {
    if (typing !== null && made) return made.patterns;
    const { blockedWords, useRegex, caseSensitive } = settings.store;
    const key = JSON.stringify([blockedWords, useRegex, caseSensitive]);
    if (made?.key !== key) {
        // A message can come between a key and its onChange: the wait starts here then.
        if (made && !now && made.words !== blockedWords) {
            wordsTyped();
            return made.patterns;
        }
        made = {
            key,
            words: blockedWords,
            literal: !useRegex,
            patterns: splitPatterns(blockedWords ?? "").map(pattern => {
                const source = useRegex ? pattern : wholeWord(pattern);
                try { return { pattern, regex: new RegExp(source, (caseSensitive ? "" : "i") + (useRegex ? "" : "u")) }; } catch (e: any) { return { pattern, error: String(e?.message ?? e) }; }
            })
        };
    }
    return made.patterns;
}

// What the test field said, kept until its text or a setting changes: the settings are drawn all the time.
let tested: { by: typeof made; input: string; results: Map<string, string>; } | null = null;

function tryOut({ pattern, regex, error }: Pattern, input: string) {
    if (error) return error;
    if (tested?.by !== made || tested?.input !== input) tested = { by: made, input, results: new Map() };
    const { results } = tested!;
    if (!results.has(pattern)) {
        // An expression that runs too long takes the whole draw with it, and no catch sees that. So this
        // is what stands there then, and the next draw doesn't try it again.
        results.set(pattern, "too slow, it is cut off and blocks nothing");
        results.set(pattern, regex!.test(input) ? "matches" : "doesn't match");
    }
    return results.get(pattern);
}

function RegexHelper() {
    const [rawInput, setTestInput] = useState("");
    settings.use(["blockedWords", "caseSensitive", "useRegex"]);
    useEffect(() => applyTyped, []);
    const list = patterns();
    const testInput = made?.literal ? literal(rawInput) : rawInput;

    return (
        <Flex flexDirection="column" gap={8}>
            <TextInput id="blockkeywords-test" placeholder="Input to test..." value={rawInput} onChange={setTestInput} />
            {list.length === 0
                ? <Paragraph>No patterns configured</Paragraph>
                : list.map(p => (
                    <Card key={p.pattern} style={{ padding: "8px 12px" }}>
                        <Paragraph>{`${p.pattern}: ${tryOut(p, testInput)}`}</Paragraph>
                    </Card>
                ))}
        </Flex>
    );
}

const settings = definePluginSettings({
    blockedWords: {
        type: OptionType.STRING,
        description: "Comma-separated list of words to block",
        default: "",
        onChange: wordsTyped
    },
    useRegex: {
        type: OptionType.BOOLEAN,
        description: "Use each value as a regular expression when checking message content (advanced). One that takes too long on a message is cut off, and that message then goes through.",
        default: false
    },
    regexHelper: {
        type: OptionType.COMPONENT,
        description: "Test your regular expressions against a sample input",
        component: RegexHelper
    },
    caseSensitive: {
        type: OptionType.BOOLEAN,
        description: "Whether to use a case sensitive search or not",
        default: false
    }
});

// Raw messages, as Discord sends them.
export function containsBlockedKeywords(message: any) {
    const list = patterns();
    if (!list.length || !message) return false;
    const test = (text: unknown) => {
        if (typeof text !== "string") return false;
        const sample = made?.literal ? literal(text) : text;
        return list.some(p => p.regex?.test(sample));
    };
    return test(message.content) || !!message.embeds?.some((e: any) => test(e?.description) || test(e?.title));
}

const isMine = (message: any) => message?.author?.id != null && message.author.id === UserStore.getCurrentUser()?.id;
const isBlocked = (message: any) => !isMine(message) && containsBlockedKeywords(message);

const MAX_LIMIT = 100;   // Discord's largest page

export default definePlugin({
    name: "BlockKeywords",
    description: "Blocks messages containing specific user-defined keywords, as if the user sending them was blocked.",
    tags: ["Appearance", "Customisation", "Privacy"],
    authors: [EquicordDevs.catcraft, EquicordDevs.secp192k1],
    privacy: [],
    security: [],
    settings,

    start: applyTyped,   // (reads the words, so that there are some to go by while new ones are typed)
    stop: applyTyped,    // (a timer of the plugin's ends with it)

    gateway: {
        MESSAGE_CREATE(d) { if (isBlocked(d)) return null; },
        MESSAGE_UPDATE(d) { if (isBlocked(d)) return null; },
    },

    // As NoBlockedMessages does: a page that comes back shorter than asked for reads as the start of
    // the channel, so a bigger one is asked for, and Cinder cuts what is left to the size Phoenix
    // wanted (core/http.cpp).
    httpUrl: {
        "GET /channels/:id/messages"(url: string) {
            const q = url.indexOf("?");
            if (q < 0 || !patterns().length) return;
            const query = new URLSearchParams(url.slice(q + 1)), limit = Number(query.get("limit"));
            if (!(limit > 0 && limit < MAX_LIMIT) || query.has("around")) return;
            query.set("limit", String(Math.min(MAX_LIMIT, limit * 2)));
            return `${url.slice(0, q)}?${query}`;
        },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any) {
            if (!Array.isArray(body)) return;
            const kept = body.filter(m => !isBlocked(m));
            if (kept.length !== body.length) return kept;
        },
    },
});
