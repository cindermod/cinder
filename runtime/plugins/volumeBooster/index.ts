/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's VolumeBooster (Devs.Nuckyz, Devs.sadan).
 *
 * What it does on Phoenix: the User Volume and Stream Volume sliders in the user context menu go
 * up to 200% times the multiplier, as Vencord raises their maxValue on desktop. The sliders are
 * Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's counterpart of a
 * Vencord plugin's patches); it runs while the plugin is enabled. Vencord's web-only audio patches
 * (Web Audio gain nodes) have no counterpart: Phoenix plays voice through its native engine, as
 * Discord desktop does.
 *
 * Volumes over 200% across restarts (Vencord's AudioContextSettings and MediaEngineStore patches):
 * the volume of a user or stream is synced to Discord in settings proto 1 (field 16). Phoenix sends
 * anything over 200 as 200 itself, so native.cpp remembers what was set with the menu's
 * sliders, and for whom. It is kept here (DataStore, per account, with the
 * modified_at that was sent). When that entry comes back as 200 with the same modified_at (READY,
 * the settings requests, USER_SETTINGS_PROTO_UPDATE), the kept value is put back before Phoenix
 * reads it. Changed on another device since (another modified_at): theirs wins and the record goes.
 * Only that float is written, in place (sync.ts); a proto that doesn't parse goes through as it is.
 * Phoenix takes a volume over 200 from READY as it is. Each sync logs what was sent and received.
 */

import * as DataStore from "@api/DataStore";
import { addGatewayInterceptor, onlyChanged } from "@api/Gateway";
import { addHttpInterceptor } from "@api/Http";
import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { accountCertain, accountGeneration, currentLogin, UserStore } from "cinder/stores";

import { capOutgoing, compareAt, Kept, MAX_SYNCED, restoreIncoming } from "./sync";

const logger = new Logger("VolumeBooster");
const STORE_KEY = "VolumeBooster_syncedVolumes";
const Native = VencordNative.pluginHelpers.VolumeBooster as { sets?(): [id: string, stream: boolean, volume: number, msAgo: number][]; } | undefined;

// account id -> "u:<id>" / "s:<id>" -> what was capped. null until loaded (nothing restored before).
let records: { [account: string]: { [key: string]: Kept; }; } | null = null;
let stopReady: (() => void) | null = null;
let warned = false;
let runs = 0;   // start() reads the DataStore asynchronously: a stop() meanwhile wins

// Settings requests in flight, by method, with the account generation they were made under. An
// answer has no account in it and answers can come in any order, so: once requests of two
// accounts are in flight together, no answer is changed until all of them have been answered
// (`mixed`); otherwise an answer is changed when every request in flight is the current
// account's. An answer with none in flight is unpaired and left alone. A request with no answer
// after 2 minutes is forgotten, but its answer could still come, for any account by then: from
// then on no answer of that method is changed until Discord restarts (`lost`, logged once). The
// same when the plugin is turned on during a session (also after off and on): requests made
// before were not seen, so answers can't be paired. READY identifies its own account.
// Unscoped updates can use the current account only while the login is confirmed.
const inflight: { [method: string]: { gen: number | null; at: number; }[]; } = { GET: [], PATCH: [] };
const mixed: { [method: string]: boolean; } = { GET: false, PATCH: false };
const lost: { [method: string]: boolean; } = { GET: false, PATCH: false };
const unpairedLogged = new Set<string>();
// UserStore can still show the previous account after a new sign-in begins.
const confirmedAccount = () => accountCertain() ? currentLogin()?.id : undefined;
function sent(method: string) {
    inflight[method].push({ gen: accountCertain() ? accountGeneration() : null, at: Date.now() });
}
function answered(method: string) {
    const now = Date.now(), gen = accountGeneration();
    const before = inflight[method].length;
    const list = inflight[method] = inflight[method].filter(r => now - r.at < 120_000);
    if (list.length < before && !lost[method]) {
        lost[method] = true;
        logger.info(`${method} settings: a request got no answer in 2 minutes; its answers are left as they are until Discord restarts`);
    }
    if (!list.length) {
        mixed[method] = false;
        if (!unpairedLogged.has(method)) { unpairedLogged.add(method); logger.info(`${method} settings: an answer with no request seen, left as it is (logged once)`); }
        return false;
    }
    if (!accountCertain() || list.some(r => r.gen !== gen)) mixed[method] = true;
    const ok = !mixed[method] && !lost[method];
    list.shift();   // one request answered (which one is not known: only the count matters)
    if (!list.length) mixed[method] = false;
    return ok;
}

// The login the volumes are set under. What was set before it was seen may be another's, and is thrown
// away: by order, not by time, as the computer's clock can be changed meanwhile.
let login: string | null = null;
function newLogin() {
    login = null;
    Native?.sets?.();   // (reading empties the list)
}
function loginNow() {
    const account = confirmedAccount();
    if (!account) { login = null; return; }
    login = `${accountGeneration()}:${account}`;
    return account;
}

// What was set with the sliders since the last look: over 200 it is kept, for that person's voice or
// stream; anything else ends what was kept (Phoenix syncs that itself).
// Says whether anything was set.
const SAME_MS = 250;   // (Phoenix stamps the entry just after the slider's change)
function look(): boolean {
    const sets = Native?.sets?.() ?? [], now = Date.now(), before = login, account = loginNow();
    if (!account || login !== before || !records) return sets.length > 0;
    const rec = records[account] ??= {}, kept: number[] = [];
    let changed = false;
    for (const [id, stream, volume, ago] of sets) {
        const key = (stream ? "s:" : "u:") + id;
        if (volume > MAX_SYNCED) {
            rec[key] = { volume, modifiedAt: String(Math.round(now - ago) + SAME_MS), upTo: true };
            kept.push(volume);
        } else if (Object.hasOwn(rec, key)) delete rec[key];
        else continue;
        changed = true;
    }
    if (!changed) return sets.length > 0;
    save();
    watchReady();
    if (kept.length) logger.info(`kept here as set: ${kept.map(v => `${Math.round(v)}%`).join(", ")}`);
    return true;
}
// While a menu with a slider may be open.
const LOOK_MS = 2000, LOOK_FOR_MS = 60_000;
let timer: ReturnType<typeof setTimeout> | null = null, until = 0;
function onMenu() {
    look();
    until = Date.now() + LOOK_FOR_MS;
    timer ??= setTimeout(lookAgain, LOOK_MS);
}
function lookAgain() {
    if (look()) until = Date.now() + LOOK_FOR_MS;   // (still in use)
    timer = Date.now() < until ? setTimeout(lookAgain, LOOK_MS) : null;
}

const mine = (account: string | undefined) => (account && records?.[account]) || null;
function save() { if (records) DataStore.set(STORE_KEY, records); }
// READY is big: only read while some account has a volume kept.
function watchReady() {
    const any = records && Object.values(records).some(r => Object.keys(r).length);
    if (any && !stopReady) stopReady = addGatewayInterceptor("READY", (d: any) => restore(d?.user_settings_proto, d?.user?.id, "all", "READY", v => {
        d.user_settings_proto = v;
        return onlyChanged([["user_settings_proto"]]);
    }));
    else if (!any && stopReady) { stopReady(); stopReady = null; }
}

function cap(body: any, req: { path: string; }) {
    if (!/\/settings-proto\/1$/.test(req.path)) return;
    sent("PATCH");
    if (typeof body?.settings !== "string") return;
    const account = confirmedAccount();
    const r = capOutgoing(body.settings);
    if (!r.ok) {
        if (!warned) { warned = true; logger.warn("settings proto 1 did not parse; sent as it is (logged once)"); }
        return;
    }
    if (r.at200.length) logger.info(`sent at 200% as Phoenix had them: ${r.at200.length}`);
    look();
    if (account && records) settle(records[account] ??= {}, r.at200);
    if (r.proto === null) return;
    // (A volume over 200 that isn't the one that counts, e.g. a key's earlier entry: capped, not kept.)
    if (!r.capped.length) return { ...body, settings: r.proto };
    if (account && records) {
        const rec = records[account] ??= {};
        for (const c of r.capped) {
            // Without a modified_at it could never be matched; a newer record (a later change, this
            // being an older one sent again) stays.
            if (c.modifiedAt === null) continue;
            const old = Object.hasOwn(rec, c.key) ? rec[c.key] : null;
            if (!old || compareAt(c.modifiedAt, old.modifiedAt) >= 0) rec[c.key] = { volume: c.volume, modifiedAt: c.modifiedAt };
        }
        save();
        watchReady();
    }
    logger.info(`sent ${r.capped.map(c => `${c.volume}% as ${MAX_SYNCED}%${c.modifiedAt === null ? " (no modified_at: not kept)" : ""}`).join(", ")}${account && records ? ", kept here" : " (not kept: no account or records yet)"}`);
    return { ...body, settings: r.proto };
}

// Phoenix doesn't limit a volume that was put back for it: with the plugin turned off it would sync it
// as it is. So from the first one put back until Discord restarts, this sends them as 200 as well.
// Not only added in stop(): the core stops asking a plugin's own handlers at once when it is turned
// off (core/js.cpp wanted_locked), and stop() runs later.
let capping = false;
// (unowned: a plugin's own interceptor isn't asked while the plugin is off)
const capWhileOff = (globalThis as any).__cinder.unowned((body: any, req: { path: string; }) => {
    if (!/\/settings-proto\/1$/.test(req.path) || typeof body?.settings !== "string") return;
    const r = capOutgoing(body.settings);
    if (r.proto !== null) return { ...body, settings: r.proto };
});

// The entries Phoenix sent as 200 that a volume was kept for get their own modified_at.
function settle(rec: { [key: string]: Kept; }, at200: { key: string; modifiedAt: string | null; }[]) {
    let changed = false;
    for (const { key, modifiedAt } of at200) {
        const old = Object.hasOwn(rec, key) ? rec[key] : null;
        if (!old?.upTo || modifiedAt === null || compareAt(modifiedAt, old.modifiedAt) > 0) continue;
        rec[key] = { volume: old.volume, modifiedAt };
        changed = true;
    }
    if (changed) save();
}

// A synced settings proto 1 coming in: kept volumes put back where it is ours (see sync.ts).
// drop: which records it may drop. "all" when the proto is the account's whole settings (READY, a
// full update): records changed elsewhere and those of ids no longer in it. "stale" for a partial
// update: only the changed ones (also one just set, whose entry hasn't been synced yet: "upTo"). "none" for REST answers, which may arrive after an account switch
// (only an exact modified_at match puts a value back, so the wrong account's answer changes nothing).
type Drop = "all" | "stale" | "none";
function restore<T>(proto: unknown, account: string | undefined, drop: Drop, what: string, replace: (v: string) => T): T | undefined {
    const rec = mine(account);
    if (!rec || typeof proto !== "string") return;
    // (An answer could be another account's: only an exact match there.)
    const r = restoreIncoming(proto, drop === "none" ? Object.fromEntries(Object.entries(rec).filter(([, k]) => !k.upTo)) : rec);
    if (!r.ok) {
        if (!warned) { warned = true; logger.warn(`${what}: settings proto 1 did not parse; left as it is (logged once)`); }
        return;
    }
    const back = r.restored.map(k => `${rec[k].volume}%`).join(", ") || "none";   // (before anything is dropped)
    let changed = false;
    for (const [k, modifiedAt] of Object.entries(r.settled)) { rec[k] = { volume: rec[k].volume, modifiedAt }; changed = true; }
    if (drop !== "none") for (const k of r.stale) { delete rec[k]; changed = true; }
    if (drop === "all") for (const k of Object.keys(rec)) if (!r.seen!.has(k) && !rec[k].upTo) { delete rec[k]; changed = true; }
    if (changed) { save(); watchReady(); }
    logger.info(`${what}: put back ${back}${r.stale.length && drop !== "none" ? `; changed elsewhere, dropped: ${r.stale.length}` : ""}`);
    if (r.restored.length && !capping) {
        addHttpInterceptor("request", "PATCH /users/@me/settings-proto/:id", capWhileOff);
        capping = true;
    }
    return r.proto ? replace(r.proto) : undefined;
}

const settings = definePluginSettings({
    multiplier: {
        description: "Volume Multiplier. Loud sound can damage your hearing, most of all in headphones: turn others up slowly.",
        type: OptionType.SLIDER,
        markers: makeRange(1, 5, 0.5),
        default: 2,
        stickToMarkers: true,
    }
});

export default definePlugin({
    name: "VolumeBooster",
    authors: [Devs.Nuckyz, Devs.sadan],
    privacy: [
        { text: "Keeps the volumes over 200% that you set for people on this computer." },
    ],
    security: [],
    description: "Allows you to set the user and stream volume above the default maximum",
    tags: ["Voice", "Utility"],
    settings,

    // For hosts that read choices (phones), which keep what is saved to the account at 200% themselves.
    choices: { "calls.maxVolume": () => settings.store.multiplier },

    contextMenus: { "user-context": onMenu, "stream-context": onMenu },

    httpRequest: {
        "PATCH /users/@me/settings-proto/:id": cap,
        // (Seen only if Phoenix's GET goes through the request hook; else GET answers stay unpaired.)
        "GET /users/@me/settings-proto/:id"(_body: any, req: any) { if (/\/settings-proto\/1$/.test(req.path)) sent("GET"); },
    },
    httpResponse: {
        "GET /users/@me/settings-proto/:id"(body: any, req: any) {
            if (/\/settings-proto\/1$/.test(req.path) && answered("GET")) return restore(body?.settings, confirmedAccount(), "none", "GET settings", v => ({ ...body, settings: v }));
        },
        "PATCH /users/@me/settings-proto/:id"(body: any, req: any) {
            if (/\/settings-proto\/1$/.test(req.path) && answered("PATCH")) return restore(body?.settings, confirmedAccount(), "none", "PATCH settings", v => ({ ...body, settings: v }));
        },
    },
    flux: {
        // Before anything can be set under the new login.
        CONNECTION_OPEN() { newLogin(); loginNow(); },
        LOGOUT: newLogin,
    },

    gateway: {
        USER_SETTINGS_PROTO_UPDATE(d: any) {
            if (d?.settings?.type !== 1) return;
            look();
            return restore(d.settings.proto, confirmedAccount(), d.partial ? "stale" : "all", "USER_SETTINGS_PROTO_UPDATE",
                v => ({ ...d, settings: { ...d.settings, proto: v } }));
        },
    },

    async start() {
        const run = ++runs;
        if (UserStore.getCurrentUser() && !(lost.GET && lost.PATCH)) {   // Discord's requests so far were not seen
            lost.GET = lost.PATCH = true;
            logger.info("turned on during a session: settings answers are left as they are until Discord restarts (READY and live updates still put volumes back)");
        }
        const stored = await DataStore.get(STORE_KEY);
        if (run !== runs) return;
        records = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
        watchReady();
    },
    stop() {
        runs++;
        inflight.GET = [];
        inflight.PATCH = [];
        mixed.GET = mixed.PATCH = false;   // (`lost` stays: answers to requests from before can still come)
        stopReady?.();
        stopReady = null;
        // Turned off: what is set from now on isn't seen, and Discord sends nothing when such a volume
        // goes down to exactly 200. Put back later it would be louder than chosen, so none is kept.
        if (!isPluginEnabled("VolumeBooster")) { records = {}; save(); }
        records = null;
        login = null;
        if (timer) clearTimeout(timer);
        timer = null;
    },
});
