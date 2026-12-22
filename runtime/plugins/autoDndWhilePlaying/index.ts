/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord reacts to Discord's game detection (RUNNING_GAMES_CHANGE) and changes your synced
// status setting. Phoenix has no such event for plugins, but the presence it sends carries a
// "Playing" activity (type 0) while it detects a game, so that is the detector: the presence goes
// out unchanged. The status setting is changed as in Vencord, through Discord's settings API (PATCH
// /users/@me/settings-proto/1, PreloadedUserSettings.status.status), so other sessions and
// Phoenix's own status menu follow. The current setting comes from READY and later updates; Phoenix
// identifies with the settings version it has cached, so READY often leaves the proto out, and then
// it is fetched (GET /users/@me/settings-proto/1) when first needed. A change waits a few seconds,
// so a presence that flaps does not send several. Only Phoenix's own "Playing" activity counts:
// plugins see the presence in folder order, so CustomRPC's is added after this one looks.
// All of this is about one account: after a switch to another, nothing of the old one's status is used
// or put back. The old account then keeps the status this plugin gave it, as a request made now would
// go out as the new one.

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { accountGeneration } from "cinder/stores";
import { RestAPI, UserStore } from "@webpack/common";

const logger = new Logger("AutoDNDWhilePlaying");
const SETTLE_MS = 3000;

let savedStatus: string | null = null;
let lastStatus: string | null = null;   // the synced status setting, as last seen (null: not known yet)
let playing = false, timer: any = null, seenPresence = false;
let fetching: Promise<void> | null = null;
let gen = accountGeneration();   // the account all of the above is about
// From IDENTIFY to its READY nobody has said yet whose connection it is: nothing is decided or written
// then, only the last presence that went out is kept (identified), and that a decision was due (owed).
let connecting = false, identified: any = null, owed = false;

// Whether another account is in than the one all of the above is about: then it is forgotten.
function switched() {
    if (gen === accountGeneration()) return false;
    gen = accountGeneration();
    if (savedStatus) logger.info("another account: the status to put back is forgotten");
    savedStatus = lastStatus = null;
    fetching = null;
    clearTimeout(timer);
    timer = null;
    playing = owed = false;
    return true;
}

function identify(presence: any) {
    connecting = true;
    identified = presence ?? null;
    if (timer) owed = true;
    clearTimeout(timer);
    timer = null;
}

function ready() {
    const presence = identified, due = !switched() && owed;
    connecting = owed = false;
    identified = null;
    see(presence, "IDENTIFY");
    if (due && !timer) timer = setTimeout(apply, SETTLE_MS);   // (a reconnect of the same account)
}

const settings = definePluginSettings({
    statusToSet: {
        type: OptionType.SELECT,
        description: "Status to set while playing a game",
        options: [
            { label: "Online", value: "online" },
            { label: "Idle", value: "idle" },
            { label: "Do Not Disturb", value: "dnd", default: true },
            { label: "Invisible", value: "invisible" },
        ]
    }
});

// ---- PreloadedUserSettings.status.status (fields 11 > 1 > 1: a StringValue) ----
const STATUS = 11;

function bytesOf(base64: string) {
    const s = atob(base64), b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
}

// The last length-delimited field `field` in b[start, end), as [start, end); null when missing.
function lastField(b: Uint8Array, field: number, start: number, end: number): [number, number] | null {
    let i = start, found: [number, number] | null = null;
    const varint = () => { let r = 0, m = 1, c; do { if (i >= end) throw new Error("truncated"); c = b[i++]; r += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return r; };
    while (i < end) {
        const key = varint(), w = key & 7;
        if (w === 0) varint();
        else if (w === 2) { const len = varint(); if (key >>> 3 === field) found = [i, i + len]; i += len; }
        else if (w === 1) i += 8;
        else if (w === 5) i += 4;
        else throw new Error("unknown wire type");
    }
    if (i > end) throw new Error("truncated");
    return found;
}

// The status setting in a PreloadedUserSettings proto (base64); undefined when it is not in it.
export function statusOf(base64: string): string | undefined {
    try {
        const b = bytesOf(base64);
        const status = lastField(b, STATUS, 0, b.length);
        const value = status && lastField(b, 1, status[0], status[1]);
        const str = value && lastField(b, 1, value[0], value[1]);
        if (!str) return value ? "" : undefined;
        let s = "";
        for (let i = str[0]; i < str[1]; i++) s += String.fromCharCode(b[i]);
        return s;
    } catch { return undefined; }
}

// A PreloadedUserSettings proto (base64) with only the status setting: what Discord's client sends.
export function encodeStatus(status: string) {
    const len = (n: number) => { const out: number[] = []; while (n > 0x7f) { out.push(n & 0x7f | 0x80); n >>>= 7; } out.push(n); return out; };
    const field = (no: number, body: number[]) => [no << 3 | 2, ...len(body.length), ...body];
    const str = [...status].map(c => c.charCodeAt(0) & 0xff);
    return btoa(String.fromCharCode(...field(STATUS, field(1, field(1, str)))));
}

// Vencord's handleUserSettingsChange: a status picked meanwhile is not put back later.
function seeStatus(status: string) {
    if (status !== lastStatus) {
        lastStatus = status;
        savedStatus = null;
    }
}

// Written only as the account it is meant for: Discord is asked first whose requests these are, as
// between a sign-out and the next READY they may already go out as somebody else. Any doubt, and it is
// dropped.
async function setStatus(status: string) {
    lastStatus = status;
    const from = gen, me = UserStore.getCurrentUser()?.id;
    try {
        const as = (await RestAPI.get({ url: "/users/@me" }))?.body?.id;
        if (!me || as !== me || connecting || from !== accountGeneration()) {
            if (from === gen) savedStatus = lastStatus = null;
            return logger.info("not the account this status is for: dropped");
        }
        const r = await RestAPI.patch({ url: "/users/@me/settings-proto/1", body: { settings: encodeStatus(status) } });
        logger.info(`status set to ${status} (HTTP ${r?.status})`);
    } catch (e) {
        logger.error(`Failed to set status ${status}`, e);
    }
}

// The status setting from Discord's settings API, when READY did not carry it.
function fetchStatus() {
    const from = gen;
    const mine: Promise<void> = fetching ??= RestAPI.get({ url: "/users/@me/settings-proto/1" }).then((r: any) => {
        if (from !== accountGeneration()) return;   // the account before this one's
        const proto = r?.body?.settings;
        if (typeof proto !== "string") return logger.info("settings-proto/1 has no settings in it");
        if (lastStatus === null) seeStatus(statusOf(proto) || "online");   // an update meanwhile wins
        logger.info(`status setting fetched: ${lastStatus}`);
    }, e => logger.error("Failed to fetch the status setting", e)).finally(() => { if (fetching === mine) fetching = null; });
    return mine;
}

// Vencord's RUNNING_GAMES_CHANGE handler, on the detected state once it has settled.
async function apply() {
    timer = null;
    if (switched()) return;
    const from = gen;
    if (lastStatus === null) {
        logger.info("status setting not known yet, fetching it");
        await fetchStatus();
        if (timer || from !== accountGeneration()) return;   // the state changed meanwhile: that run decides
        if (connecting) { owed = true; return; }
        if (lastStatus === null) return logger.info("status setting still not known: nothing changed");
    }
    const status = lastStatus, target = settings.store.statusToSet;
    if (playing) {
        if (status === target) logger.info(`playing: already ${status}`);
        else if (status === "invisible") logger.info("playing: invisible, left alone");
        else {
            logger.info(`playing: ${status} -> ${target}`);
            savedStatus = status;
            await setStatus(target);
        }
    } else if (savedStatus) {
        const toRestore = savedStatus;
        savedStatus = null;
        if (status !== toRestore) {
            logger.info(`stopped playing: ${status} -> ${toRestore}`);
            await setStatus(toRestore);
        } else logger.info(`stopped playing: already ${status}`);
    } else logger.info(`stopped playing: nothing to put back (${status})`);
}

function see(presence: any, from: string) {
    if (connecting) {
        identified = presence ?? identified;
        return;
    }
    switched();
    if (!presence || !Array.isArray(presence.activities)) return;
    const now = presence.activities.some((a: any) => a?.type === 0);
    const types = presence.activities.map((a: any) => a?.type).join(",") || "none";
    if (!seenPresence) {
        seenPresence = true;
        logger.info(`first presence (${from}): activity types ${types}`);
    }
    if (now === playing) return;
    playing = now;
    logger.info(`${now ? "playing" : "not playing"} (${from}, activity types ${types}); deciding in ${SETTLE_MS / 1000} s`);
    clearTimeout(timer);
    timer = setTimeout(apply, SETTLE_MS);
}

export default definePlugin({
    name: "AutoDNDWhilePlaying",
    description: "Automatically updates your online status (online, idle, dnd) when launching games",
    tags: ["Activity", "Utility"],
    authors: [Devs.thororen],
    settings,

    flux: {
        READY(e: any) {
            ready();
            if (typeof e?.userSettingsProto !== "string") {
                logger.info("READY has no userSettingsProto: the status setting is fetched when needed");
                return;
            }
            seeStatus(statusOf(e.userSettingsProto) || "online");   // not in it: Discord's default
            logger.info(`READY: status setting ${lastStatus}`);
        },
        USER_SETTINGS_PROTO_UPDATE(e: any) {
            switched();
            if (e?.settings?.type !== 1 || typeof e.settings.proto !== "string") return;
            const status = statusOf(e.settings.proto);
            // A partial update leaves out what did not change; a full one leaves out defaults.
            if (status) seeStatus(status);
            else if (!e.partial) seeStatus("online");
            else return;
            logger.info(`status setting updated: ${lastStatus}`);
        },
    },

    // Only watched: whether Phoenix's presence has a game in it. Nothing is changed.
    gatewaySend: {
        IDENTIFY(d: any) { identify(d?.presence); },
        PRESENCE_UPDATE(d: any) { see(d, "op 3"); },
    },

    start() { gen = accountGeneration(); },

    stop() {
        switched();
        // The status this plugin changed goes back (as when the game stops): with savedStatus kept,
        // the next start's first status update would only forget it.
        if (savedStatus && !connecting) {   // (not while it is open whose status it would be)
            logger.info(`stopped: ${lastStatus} -> ${savedStatus}`);
            void setStatus(savedStatus);
        }
        savedStatus = null;
        connecting = owed = false;
        clearTimeout(timer);
        timer = null;
        playing = false;
        identified = null;
        seenPresence = false;
        lastStatus = null;   // updates are not seen while stopped: fetched again when next needed
    },
});
