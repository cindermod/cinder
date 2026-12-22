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
// - changed words count at once, for what is loaded after that.

import { definePluginSettings } from "@api/Settings";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import definePlugin, { OptionType } from "@utils/types";
import { TextInput, UserStore, useState } from "@webpack/common";

function splitPatterns(input: string): string[] {
    return input
        .replace(/\[([^\]]*)\]/g, m => m.replace(/,/g, "\x00")) // protect commas in [...]
        .replace(/\{(\d+,?\d*|,\d+)\}/g, m => m.replace(",", "\x00")) // protect commas in {n,m}
        .split(",")
        .map(s => s.replace(/\x00/g, ",").trim())
        .filter(Boolean);
}

type Pattern = { pattern: string; regex?: RegExp; error?: string; };
let made: { key: string; patterns: Pattern[]; } | null = null;

// The settings' patterns, made again only when a setting changed.
function patterns(): Pattern[] {
    const { blockedWords, useRegex, caseSensitive } = settings.store;
    const key = JSON.stringify([blockedWords, useRegex, caseSensitive]);
    if (made?.key !== key) {
        made = {
            key,
            patterns: splitPatterns(blockedWords ?? "").map(pattern => {
                const source = useRegex ? pattern : `\\b${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`;
                try { return { pattern, regex: new RegExp(source, caseSensitive ? "" : "i") }; } catch (e: any) { return { pattern, error: String(e?.message ?? e) }; }
            })
        };
    }
    return made.patterns;
}

function RegexHelper() {
    const [testInput, setTestInput] = useState("");
    settings.use(["blockedWords", "caseSensitive", "useRegex"]);
    const list = patterns();

    return (
        <Flex flexDirection="column" gap={8}>
            <TextInput id="blockkeywords-test" placeholder="Input to test..." value={testInput} onChange={setTestInput} />
            {list.length === 0
                ? <Paragraph>No patterns configured</Paragraph>
                : list.map(({ pattern, regex, error }) => (
                    <Card key={pattern}>
                        <Paragraph>{`${pattern}: ${error ?? (regex!.test(testInput) ? "matches" : "doesn't match")}`}</Paragraph>
                    </Card>
                ))}
        </Flex>
    );
}

const settings = definePluginSettings({
    blockedWords: {
        type: OptionType.STRING,
        description: "Comma-separated list of words to block",
        default: ""
    },
    useRegex: {
        type: OptionType.BOOLEAN,
        description: "Use each value as a regular expression when checking message content (advanced)",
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
    const test = (text: unknown) => typeof text === "string" && list.some(p => p.regex?.test(text));
    return test(message.content) || !!message.embeds?.some((e: any) => test(e?.description) || test(e?.title));
}

const isMine = (message: any) => message?.author?.id != null && message.author.id === UserStore.getCurrentUser()?.id;
const isBlocked = (message: any) => !isMine(message) && containsBlockedKeywords(message);

const MAX_LIMIT = 100;   // Discord's largest page

export default definePlugin({
    name: "BlockKeywords",
    description: "Blocks messages containing specific user-defined keywords, as if the user sending them was blocked.",
    tags: ["Appearance", "Customisation", "Privacy"],
    authors: [
        { name: "catcraft", id: 290162449213292546n },
        { name: "secp192k1", id: 477497542205243392n }
    ],
    settings,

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
