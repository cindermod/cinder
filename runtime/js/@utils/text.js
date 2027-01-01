/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/text.ts
import { isTruthy } from "@utils/guards";

export const wordsFromCamel = text => text.split(/(?=[A-Z][a-z])|(?<=[a-z])(?=[A-Z])/).map(w => /^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase());
export const wordsFromSnake = text => text.toLowerCase().split("_");
export const wordsFromKebab = text => text.toLowerCase().split("-");
export const wordsFromPascal = text => text.split(/(?=[A-Z])/).map(w => w.toLowerCase());
export const wordsFromTitle = text => text.toLowerCase().split(" ");
export const wordsToCamel = words => words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join("");
export const wordsToSnake = words => words.join("_").toUpperCase();
export const wordsToKebab = words => words.join("-").toLowerCase();
export const wordsToPascal = words => words.map(w => w[0].toUpperCase() + w.slice(1)).join("");
export const wordsToTitle = words => words.map(w => w[0].toUpperCase() + w.slice(1)).join(" ");

const units = ["years", "months", "weeks", "days", "hours", "minutes", "seconds"];
const unitName = (unit, isOne, short) => short !== false ? unit[0] : isOne ? unit.slice(0, -1) : unit;

// What Discord's moment.duration(time, unit) says for each unit. It counts 400 years as 146097 days, and its days are
// all of those that make no whole month: the weeks are in them.
const MS = { hours: 3600000, minutes: 60000, seconds: 1000 };
const DAYS_IN_MONTH = 146097 / 4800;
function parts(time, unit) {
    let months = unit === "years" ? time * 12 : unit === "months" ? time : 0;
    const seconds = Math.trunc((MS[unit] ?? 0) * time / 1000);
    let days = (unit === "weeks" ? time * 7 : unit === "days" ? time : 0) + Math.trunc(seconds / 86400);
    const whole = Math.trunc(days / DAYS_IN_MONTH);
    months += whole;
    days -= Math.sign(whole) * Math.ceil(Math.abs(whole) * DAYS_IN_MONTH);
    return {
        years: Math.trunc(months / 12), months: months % 12, weeks: Math.trunc(days / 7), days,
        hours: Math.trunc(seconds / 3600) % 24, minutes: Math.trunc(seconds / 60) % 60, seconds: seconds % 60,
    };
}
export function formatDurationVerbose(time, unit, short = false) {
    const dur = parts(time, unit);
    const amounts = units.map(u => ({ amount: dur[u], unit: u }));
    while (amounts.at(-1)?.amount === 0) amounts.pop();
    const days = amounts.findIndex(a => a.unit === "days");
    if (days !== -1) {
        const left = amounts[days].amount % 7;
        if (left === 0) amounts.splice(days, 1); else amounts[days].amount = left;
    }
    let res = "";
    while (amounts.length) {
        const { amount, unit: u } = amounts.shift();
        if (res.length) res += amounts.length ? ", " : " and ";
        if (amount > 0 || res.length) res += `${amount} ${unitName(u, amount === 1, short)}`;
    }
    return res.length ? res : `0 ${unitName(unit, false, short)}`;
}

export function formatDuration(ms, human = false) {
    const days = Math.floor(ms / 86400000), hours = Math.floor(ms % 86400000 / 3600000);
    const minutes = Math.floor(ms % 3600000 / 60000), seconds = Math.floor(ms % 60000 / 1000);
    const pad = n => human ? n : n.toString().padStart(2, "0");
    const unit = s => human ? s : "";
    const showHours = days !== 0 || hours !== 0, showMinutes = showHours || minutes !== 0 || !human;
    const duration = [showHours && `${pad(hours)}${unit("h")}`, showMinutes && `${pad(minutes)}${unit("m")}`, `${pad(seconds)}${unit("s")}`]
        .filter(isTruthy).join(human ? " " : ":");
    return (days !== 0 ? `${days}d ` : "") + duration;
}

// Equicord's, which has the days in its row too: "01:02:03" or "1h 2m 3s".
export function formatDurationMs(ms, human = false, seconds = true) {
    const format = n => human ? n : n.toString().padStart(2, "0");
    const unit = s => human ? s : "";
    const delim = human ? " " : ":";
    const d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000);
    const m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000);
    let res = "";
    if (d) res += `${d}${unit("d")}${delim}`;
    if (h || res || !seconds) res += `${format(h)}${unit("h")}${delim}`;
    if (m || res || !human || !seconds) res += `${format(m)}${unit("m")}`;
    if (seconds && (m || res || !human)) res += delim;
    if (seconds) res += `${format(s)}${unit("s")}`;
    return res;
}

export function humanFriendlyJoin(elements, mapper = s => s) {
    const texts = elements.map(e => mapper(e));
    return texts.length < 2 ? texts.join("") : `${texts.slice(0, -1).join(", ")} and ${texts.at(-1)}`;
}

export function makeCodeblock(text, language) {
    const chars = "```";
    return `${chars}${language || ""}\n${text.replaceAll("```", "\\`\\`\\`")}\n${chars}`;
}

export function stripIndent(strings, ...values) {
    const string = String.raw({ raw: strings }, ...values);
    const match = string.match(/^[ \t]*(?=\S)/gm);
    if (!match) return string.trim();
    const minIndent = match.reduce((r, a) => Math.min(r, a.length), Infinity);
    return string.replace(new RegExp(`^[ \\t]{${minIndent}}`, "gm"), "").trim();
}

export const ZWSP = "\u200b";
export function toInlineCode(s) { return "``" + ZWSP + s.replaceAll("`", ZWSP + "`" + ZWSP) + ZWSP + "``"; }

export const escapeRegExp = RegExp.escape ?? (s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
