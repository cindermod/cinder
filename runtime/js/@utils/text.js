/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/text.ts

// Case style to words, and back: wordsToTitle(wordsFromKebab("a-b")) is "A B".
export const wordsFromCamel = text => text.split(/(?=[A-Z][a-z])|(?<=[a-z])(?=[A-Z])/).map(w => /^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase());
export const wordsFromSnake = text => text.toLowerCase().split("_");
export const wordsFromKebab = text => text.toLowerCase().split("-");
export const wordsFromPascal = text => text.split(/(?=[A-Z])/).map(w => w.toLowerCase());
export const wordsFromTitle = text => text.toLowerCase().split(" ");

const capital = w => w && w[0].toUpperCase() + w.slice(1);
export const wordsToCamel = words => words.map((w, i) => i ? capital(w) : w).join("");
export const wordsToSnake = words => words.join("_").toUpperCase();
export const wordsToKebab = words => words.join("-").toLowerCase();
export const wordsToPascal = words => words.map(capital).join("");
export const wordsToTitle = words => words.map(capital).join(" ");

// A duration in the units moment counts it in (Vencord asks moment.duration): 400 years are 146097 days.
const SECONDS = { weeks: 604800, days: 86400, hours: 3600, minutes: 60, seconds: 1 };
function amountsOf(time, unit) {
    let months = unit === "years" ? time * 12 : unit === "months" ? time : 0;
    const total = SECONDS[unit] ? Math.floor(time * SECONDS[unit]) : 0;
    let days = Math.floor(total / 86400);
    const whole = Math.floor(days * 4800 / 146097);
    months += whole;
    days -= Math.ceil(whole * 146097 / 4800);
    return [
        ["years", Math.floor(months / 12)], ["months", Math.floor(months % 12)], ["weeks", Math.floor(days / 7)], ["days", days % 7],
        ["hours", Math.floor(total / 3600) % 24], ["minutes", Math.floor(total / 60) % 60], ["seconds", total % 60],
    ];
}
// formatDurationVerbose(3723, "seconds"): "1 hour, 2 minutes and 3 seconds"; short: "1 h, 2 m and 3 s".
export function formatDurationVerbose(time, unit, short = false) {
    const say = ([u, n]) => `${n} ${short ? u[0] : n === 1 ? u.slice(0, -1) : u}`;
    // From the first unit that has something to the last one; no days are left out in between.
    const all = amountsOf(time, unit).filter(([u, n]) => n > 0 || u !== "days");
    const parts = all.slice(all.findIndex(([, n]) => n > 0), all.findLastIndex(([, n]) => n > 0) + 1);
    return humanFriendlyJoin(parts.length ? parts : [[unit, 0]], say);
}
// formatDuration(3723000): "01:02:03"; human: "1h 2m 3s".
export function formatDuration(ms, human = false) {
    const days = Math.floor(ms / 86400000), hours = Math.floor(ms % 86400000 / 3600000);
    const minutes = Math.floor(ms % 3600000 / 60000), seconds = Math.floor(ms % 60000 / 1000);
    const part = (n, unit) => human ? `${n}${unit}` : String(n).padStart(2, "0");
    const showHours = days !== 0 || hours !== 0, showMinutes = showHours || minutes !== 0 || !human;
    return (days ? `${days}d ` : "") + [showHours && part(hours, "h"), showMinutes && part(minutes, "m"), part(seconds, "s")].filter(Boolean).join(human ? " " : ":");
}

// humanFriendlyJoin(["a", "b", "c"]): "a, b and c".
export function humanFriendlyJoin(elements, mapper = s => s) {
    const words = elements.map(e => mapper(e));
    return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
export function makeCodeblock(text, language) {
    return `\`\`\`${language || ""}\n${text.replaceAll("```", "\\`\\`\\`")}\n\`\`\``;
}
export function stripIndent(strings, ...values) {
    const string = String.raw({ raw: strings }, ...values);
    const indents = string.match(/^[ \t]*(?=\S)/gm);
    if (!indents) return string.trim();
    const least = Math.min(...indents.map(i => i.length));
    return string.replace(new RegExp(`^[ \\t]{${least}}`, "gm"), "").trim();
}
export const ZWSP = "\u200b";
export const toInlineCode = s => "``" + ZWSP + s.replaceAll("`", ZWSP + "`" + ZWSP) + ZWSP + "``";
export const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
