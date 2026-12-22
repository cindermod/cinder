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
import { FluxDispatcher, RestAPI, UserStore } from "@webpack/common";

const logger = new Logger("AutoDNDWhilePlaying");
const SETTLE_MS = 3000;

let savedStatus: string | null = null;  // what to put back; null once you picked something yourself
let lastStatus: string | null = null;   // the synced status setting, as last seen or written (null: not known)
let shown: string | null = null;        // the status in the last presence that went out
let playing = false, timer: any = null, seenPresence = false;

// Every question to Discord takes a moment, and its answer counts only if nothing moved meanwhile. A
// decision (apply) therefore changes nothing above until its write goes out, and it is dropped when one
// of these is no longer what it was at its start:
let gen = accountGeneration();   // the account all of this is about
let login = 0;                   // sign-ins (IDENTIFY), a reconnect of the same account too
let choice = 0;                  // status changes that weren't this plugin's: what you picked last always wins
let deciding: object | null = null;   // the decision at work

// From IDENTIFY to its READY nobody has said yet whose connection it is: nothing is decided or written
// then, only the last presence that went out is kept (identified), and that a decision is due (owed).
let connecting = false, identified: any = null, owed = false;

// Whether another account is in than the one all of the above is about: then it is forgotten.
function switched() {
    if (gen === accountGeneration()) return false;
    gen = accountGeneration();
    if (savedStatus) logger.info("another account: the status to put back is forgotten");
    savedStatus = lastStatus = shown = deciding = null;
    clearTimeout(timer);
    timer = null;
    playing = owed = false;
    return true;
}

function identify(presence: any) {
    login++;
    connecting = true;
    identified = presence ?? null;
    if (timer || deciding) owed = true;
    clearTimeout(timer);
    timer = deciding = null;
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

// The status in a USER_SETTINGS_PROTO_UPDATE, undefined when it doesn't say.
function updatedStatus(e: any): string | undefined {
    if (e?.settings?.type !== 1 || typeof e.settings.proto !== "string") return undefined;
    // A partial update leaves out what did not change; a full one leaves out defaults.
    return statusOf(e.settings.proto) || (e.partial ? undefined : "online");
}

// Vencord's handleUserSettingsChange: a status picked meanwhile is not put back later.
function seeStatus(status: string) {
    if (status === lastStatus) return;
    if (lastStatus !== null) choice++;   // (else it was only not known yet)
    lastStatus = status;
    savedStatus = null;
}

// You went invisible and the setting hasn't come back from Discord yet: the presence is there first.
const hidden = () => shown === "invisible" && lastStatus !== "invisible";

// Whether requests go out as the account Cinder knows. Between a sign-out and the next IDENTIFY they may
// already go out as somebody else, so a status is read and written only after a yes to this.
async function isMe() {
    const me = UserStore.getCurrentUser()?.id;
    const as = (await RestAPI.get({ url: "/users/@me" }))?.body?.id;
    return !!me && as === me;
}

async function write(status: string) {
    try {
        const r = await RestAPI.patch({ url: "/users/@me/settings-proto/1", body: { settings: encodeStatus(status) } });
        logger.info(`status set to ${status} (HTTP ${r?.status})`);
    } catch (e) {
        logger.error(`Failed to set status ${status}`, e);
    }
}

// Vencord's RUNNING_GAMES_CHANGE handler, on the detected state once it has settled.
async function apply() {
    timer = null;
    if (switched()) return;
    if (connecting) { owed = true; return; }
    const run = deciding = { login, choice };
    // (a timer: the game began or ended meanwhile, and that decision is the one that counts)
    const stands = () => deciding === run && !timer && !connecting && login === run.login && choice === run.choice && gen === accountGeneration();
    try {
        if (lastStatus === null) {
            // READY did not carry it.
            logger.info("status setting not known yet, fetching it");
            const proto = (await RestAPI.get({ url: "/users/@me/settings-proto/1" }))?.body?.settings;
            const mine = await isMe();
            if (!stands()) return;
            if (!mine) { owed = true; return; }
            if (lastStatus === null && typeof proto === "string") {   // (an update meanwhile wins)
                lastStatus = statusOf(proto) || "online";
                logger.info(`status setting fetched: ${lastStatus}`);
            }
            if (lastStatus === null) return logger.info("status setting still not known: nothing changed");
        }
        const status = lastStatus as string, target = playing ? settings.store.statusToSet as string : savedStatus;
        const what = playing ? "playing" : "stopped playing";
        if (!target) return logger.info(`${what}: nothing to put back (${status})`);
        if (status === target) {
            if (!playing) savedStatus = null;
            return logger.info(`${what}: already ${status}`);
        }
        if (playing && status === "invisible") return logger.info("playing: invisible, left alone");
        const mine = await isMe();
        if (!stands() || hidden()) return logger.info(`${what}: something changed meanwhile, nothing written`);
        if (!mine) {
            owed = true;
            return logger.info(`${what}: not the account this status is for, nothing written`);
        }
        logger.info(`${what}: ${status} -> ${target}`);
        savedStatus = playing ? savedStatus ?? status : null;
        lastStatus = target;
        await write(target);
    } catch (e) {
        owed = true;   // for the next READY
        logger.error("Failed to ask Discord before a status change", e);
    } finally {
        if (deciding === run) deciding = null;
    }
}

// The plugin is switched off while it holds the status: put back, unless you pick one meanwhile. Its own
// handlers no longer run then, so this listens for itself.
async function putBack(status: string, ours: string | null) {
    const account = gen;
    let picked = false;
    const watch = (e: any) => { const now = updatedStatus(e); if (now && now !== ours) picked = true; };
    FluxDispatcher.subscribe("USER_SETTINGS_PROTO_UPDATE", watch);
    try {
        const mine = await isMe();
        if (!mine || picked || account !== accountGeneration()) return logger.info("stopped: something changed meanwhile, nothing written");
        logger.info(`stopped: ${ours} -> ${status}`);
        await write(status);
    } catch (e) {
        logger.error("Failed to ask Discord before a status change", e);
    } finally {
        FluxDispatcher.unsubscribe("USER_SETTINGS_PROTO_UPDATE", watch);
    }
}

function see(presence: any, from: string) {
    if (connecting) {
        identified = presence ?? identified;
        return;
    }
    switched();
    if (typeof presence?.status === "string") shown = presence.status;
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
            const status = updatedStatus(e);
            if (!status) return;
            if (connecting) {   // whose it is isn't known: nothing of before counts any more
                choice++;
                savedStatus = lastStatus = null;
                return;
            }
            seeStatus(status);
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
        if (savedStatus && !connecting && !hidden()) void putBack(savedStatus, lastStatus);   // (not while it is open whose status it would be)
        savedStatus = deciding = shown = null;
        connecting = owed = false;
        clearTimeout(timer);
        timer = null;
        playing = false;
        identified = null;
        seenPresence = false;
        lastStatus = null;   // updates are not seen while stopped: fetched again when next needed
    },
});
