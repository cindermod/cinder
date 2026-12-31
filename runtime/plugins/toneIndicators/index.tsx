/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/toneIndicators/index.tsx
//
// Upstream shows the meaning when you point at the indicator. Phoenix gives plugins no place inside a
// message's text, so the meanings are in a small line under the message. Indicators in code are left
// alone.

import { definePluginSettings } from "@api/Settings";
import { EquicordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { hideSpoilers } from "cinder/markdown";

import indicatorsDefault from "./indicators";

const settings = definePluginSettings({
    prefix: {
        type: OptionType.STRING,
        description: "Prefix character(s) for tone indicators.",
        default: "/",
    },
    customIndicators: {
        type: OptionType.STRING,
        description: "Custom tone indicators (format: jk=Joking; srs=Serious)",
        default: "",
    },
});

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let made: { key: string; meanings: Map<string, string>; regex: RegExp; } | null = null;

// What the settings come to, made again only when one changed.
function indicators() {
    const prefix = settings.store.prefix || "/", custom = settings.store.customIndicators || "";
    const key = JSON.stringify([prefix, custom]);
    if (made?.key === key) return made;

    // (an alias has "_" in front of it in the list)
    const meanings = new Map([...indicatorsDefault].map(([name, desc]) => [name.replace(/^_/, ""), desc]));
    // An explicit name takes precedence over its _alias in either order.
    const direct = new Map<string, string>();
    for (const entry of custom.split(";")) {
        const [raw, ...rest] = entry.split("=");
        const name = raw.trim().toLowerCase(), desc = rest.join("=").trim();
        if (!name || name === "_" || !desc) continue;
        if (name.startsWith("_")) meanings.set(name.slice(1), desc);
        else direct.set(name, desc);
    }
    for (const [name, desc] of direct) meanings.set(name, desc);
    // Longest first, or "/srs" would be read as "/s".
    const names = [...meanings.keys()].sort((a, b) => b.length - a.length).map(escapeRegex);
    // A prefix that means something in markdown is often typed with a backslash.
    const before = (/[*_~`|]/.test(prefix) ? "\\\\?" : "") + escapeRegex(prefix);
    // No slash after it: that is a path, or s/find/replace.
    made = { key, meanings, regex: new RegExp(`(?:^|\\s)${before}(${names.join("|")})(?=\\s|$|[^\\s\\w/])`, "giu") };
    return made;
}

// The indicators in a message, each once, in their order: [["srs", "Serious"], ...].
export function findIndicators(content: string): [string, string][] {
    const { meanings, regex } = indicators();
    // The label is always visible. Skip spoilers and code (including double
    // backticks), keeping escaped punctuation for custom prefixes.
    const text = hideSpoilers(content, " ").replace(/\\.|(`{1,3})(?!`)[\s\S]*?\1/g,
        (part, ticks) => ticks ? " " : part);
    const found = new Map<string, string>();
    for (const m of text.matchAll(regex)) {
        const name = m[1].toLowerCase();
        const desc = meanings.get(name);
        if (desc) found.set(name, desc);
    }
    return [...found];
}

export default definePlugin({
    name: "ToneIndicators",
    description: "Show what tone indicators like /srs, /gen, etc. mean, under the message they are in.",
    tags: ["Chat", "Utility"],
    authors: [EquicordDevs.justjxke],   // private-check: ok, the author's public credit
    privacy: [],
    security: [],
    settings,

    renderMessageAccessory({ message }: any) {
        if (!message?.content) return null;
        const found = findIndicators(message.content);
        if (!found.length) return null;
        const prefix = settings.store.prefix || "/";
        return (
            <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                {found.map(([name, desc]) => `${prefix}${name}: ${desc}`).join(" · ")}
            </span>
        );
    },
});
