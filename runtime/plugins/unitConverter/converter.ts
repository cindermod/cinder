/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/unitConverter/converter.ts
// Cinder reads a whole measurement before converting it, including feet with inches and pounds
// with ounces. It handles decimal commas, ignores ambiguous numbers and Discord markup, and leaves
// words and identifiers intact. Spaced Fahrenheit is accepted. Use exact factors in both directions
// (including multiplying inches by 2.54), then round the result for display.

import { splitMessageTokens } from "cinder/graphemes";

const METERS_PER_FOOT = 0.3048;
const CM_PER_INCH = 2.54;
const KG_PER_POUND = 0.45359237;
const G_PER_OUNCE = 28.349523125;
const KM_PER_MILE = 1.609344;

// Match even an ambiguous number in full so we never convert just its last digits.
const amount = /\d+(?:[.,]\d+)*/.source;
function readAmount(raw: string): number {
    if (!raw.includes(",")) return Number(raw);
    if (/^\d+,\d{1,2}$/.test(raw)) return Number(raw.replace(",", "."));
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) && !/^\d{1,3},\d{3}$/.test(raw))
        return Number(raw.replaceAll(",", ""));
    return NaN;
}

function measurement(units: string[]) {
    // Not inside a word, a price, a range (5-10), a fraction (1/2) or a number grouped with spaces (1 000).
    const start = /(?<![\p{L}\p{M}\p{N}\p{Sc}_@#.−-])(?<!\d[,/])(?<!(?<!\d)\d{1,3}[ \u00a0\u202f](?=\d{3}(?!\d)))/u.source;
    const end = /(?![\p{L}\p{M}\p{N}_]|\/(?!\d))/u.source;   // 100 m/s is no length
    return new RegExp(start + "([−-]?)(" + amount + ")([ \\t]*)(" + units.join("|") + ")" + end, "giu");
}

const feet = /(?:feet|foot|ft)/.source;
const inches = /in(?:ch(?:es)?)?/.source;
const pounds = /(?:lbs?|pounds?)/.source;
const ounces = /(?:ozs?|ounces?)/.source;
const fromImperial = measurement([
    // Read the pairs before their parts. A closing mark is optional after a foot mark.
    "(?:" + feet + "|['′’]) *(" + amount + ") *(?:" + inches + "|''|[\"″”])",
    "['′’] *(" + amount + ")(?![.,]\\d| *['\"″”])",
    pounds + " *(" + amount + ") *" + ounces,
    "(?:" + feet + "|" + pounds + ")(?! *\\d)",
    inches, ounces, "m[p/]h", "°?f"
]);
const fromMetric = measurement([
    "km/h", "kmph", "kph", "kilometers?/?h", "kilometers?", "kms?",
    "centimeters?", "cm", "meters?", "m", "grams?", "g", "(kilo(?:gram)?s?|kg)", "°?c"
]);

function toMetric(match: string, sign: string, raw: string, space: string, unit: string,
    height: string | undefined, unmarked: string | undefined, weight: string | undefined) {
    const n = readAmount(raw);
    if (!Number.isFinite(n)) return match;
    const length = height ?? unmarked;
    if (length !== undefined) {
        const extra = readAmount(length);
        if (!Number.isFinite(extra)) return match;
        return sign + ((n * 12 + extra) * 0.0254).toFixed(2) + "m";
    }
    if (weight !== undefined) {
        const extra = readAmount(weight);
        if (!Number.isFinite(extra)) return match;
        return sign + ((n + extra / 16) * KG_PER_POUND).toFixed(2) + "kg";
    }
    switch (unit.toLowerCase()[0]) {
        case "f":
            if (unit.length > 1) return sign + (n * METERS_PER_FOOT).toFixed(2) + "m";
            break;
        case "i": return sign + (n * CM_PER_INCH).toFixed(2) + "cm";
        case "o": return sign + (n * G_PER_OUNCE).toFixed(2) + "g";
        case "m": return sign + (n * KM_PER_MILE).toFixed(2) + "km/h";
        case "l":
        case "p": return sign + (n * KG_PER_POUND).toFixed(2) + "kg";
    }
    if (space && unit === "f") return match;
    return (((sign ? -n : n) - 32) * 5 / 9).toFixed(2) + "°C";
}

function toImperial(match: string, sign: string, raw: string, _space: string, unit: string, mass: string | undefined) {
    const n = readAmount(raw);
    if (!Number.isFinite(n)) return match;
    const u = unit.toLowerCase();
    if (u === "c" || u === "°c") return ((sign ? -n : n) * 1.8 + 32).toFixed(2) + "°F";
    if (u.startsWith("c")) return sign + (n / CM_PER_INCH).toFixed(2) + "in";
    if (u.startsWith("g")) return sign + (n / G_PER_OUNCE).toFixed(2) + "oz(s)";
    if (u.startsWith("m")) {
        const totalFeet = n / METERS_PER_FOOT;
        const whole = Math.floor(totalFeet);
        const rest = Number(((totalFeet - whole) * 12).toFixed(2));
        if (rest >= 12) return sign + (whole + 1) + "ft";
        return sign + whole + "ft" + (rest ? rest.toFixed(2) + "in" : "");
    }
    if (mass) return sign + (n / KG_PER_POUND).toFixed(2) + "lb(s)";
    return sign + (n / KM_PER_MILE).toFixed(2) + (u.endsWith("h") ? "mph" : "mi");
}

export function convert(message: string, myUnits: string): string {
    return splitMessageTokens(message).map((text: string, i: number) => {
        if (i % 2) return text;
        return myUnits === "imperial" ? text.replace(fromMetric, toImperial) : text.replace(fromImperial, toMetric);
    }).join("");
}
