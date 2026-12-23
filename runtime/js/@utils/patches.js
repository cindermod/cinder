/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/patches.ts, what works on a regular expression or a text. Phoenix has no web code to patch:
// a plugin's `patches` do nothing (writing-plugins.md, "Port a Vencord plugin").
import { runtimeHashMessageKey } from "@utils/intlHash";

// A factory of webpack's as an expression.
export const wrapFactorySource = source => `0,${source.startsWith("(") ? "" : "function"}${source.slice(source.indexOf("("))}`;

export function canonicalizeMatch(match) {
    const isString = typeof match === "string";
    const source = (isString ? match : match.source).replaceAll(/#{intl::([\w$+/]*)(?:::(\w+))?}/g, (_, key, modifier) => {
        const hashed = modifier === "raw" ? key : runtimeHashMessageKey(key);
        if (/^\d|[+/]/.test(hashed)) return isString ? `["${hashed}"]` : String.raw`(?:\["${hashed}"\])`.replaceAll("+", "\\+");
        return isString ? `.${hashed}` : String.raw`(?:\.${hashed})`;
    });
    if (isString) return source;
    // \i is an identifier.
    return new RegExp(source.replaceAll(/(\\*)\\i/g, (m, escapes) => escapes.length % 2 ? m.slice(1) : String.raw`${escapes}(?:[A-Za-z_$][\w$]*)`), match.flags);
}
export function canonicalizeReplace(replace, pluginPath) {
    if (typeof replace !== "function") return replace.replaceAll("$self", pluginPath);
    return (...args) => replace(...args).replaceAll("$self", pluginPath);
}
export function canonicalizeReplacement(replacement, pluginPath) {
    replacement.match = canonicalizeMatch(replacement.match);
    replacement.replace = canonicalizeReplace(replacement.replace, pluginPath);
}
export function canonicalizeFind(patch) { patch.find = canonicalizeMatch(patch.find); }
