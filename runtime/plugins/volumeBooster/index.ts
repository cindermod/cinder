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
 * anything over 200 as 200 itself, so the real value is what the menu's slider showed last
 * (native.cpp remembers it, onMenu says whose menu it was). From one volume over 200 to another
 * nothing is sent, so a menu is also looked at while it is in use (note). It is kept here (DataStore, per account, with the
 * modified_at that was sent). When that entry comes back as 200 with the same modified_at (READY,
 * the settings requests, USER_SETTINGS_PROTO_UPDATE), the kept value is put back before Phoenix
 * reads it. Changed on another device since (another modified_at): theirs wins and the record goes.
 * Only that float is written, in place (sync.ts); a proto that doesn't parse goes through as it is.
 * Phoenix takes a volume over 200 from READY as it is. Each sync logs what was sent and received.
 */

import * as DataStore from "@api/DataStore";
import { addGatewayInterceptor, onlyChanged } from "@api/Gateway";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { VoiceStateStore } from "@webpack/common";
import { accountCertain, accountGeneration, currentLogin, UserStore } from "cinder/stores";

import { capOutgoing, compareAt, Drawn, Kept, latestIn, MAX_SYNCED, restoreIncoming, stampsOf } from "./sync";

const logger = new Logger("VolumeBooster");
const STORE_KEY = "VolumeBooster_syncedVolumes";
const Native = VencordNative.pluginHelpers.VolumeBooster as { drawn?(): Drawn; } | undefined;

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

// What the volume sliders of the last user menus showed, by user id, for one login only (`owner`).
// The last opened menu is read when it is needed: it may still be open.
// one: somebody in voice who doesn't stream, so the menu has one slider, and it is their voice's.
interface Menu { id: string; since: number; one: boolean; }
const shown = new Map<string, { since: number; drawn: Drawn; one: boolean; }>();
// The modified_at last received for each entry ("u:<id>" / "s:<id>"): a change that isn't ours.
const received = new Map<string, string>();
const MENUS = 20;
// The menu before is on screen a moment longer: what is drawn right after a menu opens isn't counted.
const OPENING_MS = 300;
let menu: Menu | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let owner: string | undefined;
function forgetMenus() {
    shown.clear();
    received.clear();
    menu = null;
}
// The account whose menus these are; undefined: not known for certain. Another login: all forgotten.
function menusOf() {
    const account = confirmedAccount(), now = account && `${accountGeneration()}:${account}`;
    if (!now || now !== owner) forgetMenus();
    owner = now;
    return account;
}
function inVoiceOnly(id: string) {
    const voice = VoiceStateStore.getVoiceStateForUser(id);
    return !!voice && !voice.selfStream;
}
function readMenu() {
    if (!menu) return;
    menu.one &&= inVoiceOnly(menu.id);
    const age = Date.now() - menu.since - OPENING_MS;
    const drawn = (Native?.drawn?.() ?? []).filter(d => d[1] <= age);
    if (drawn.length) shown.set(menu.id, { since: menu.since, drawn, one: menu.one });
}
function onMenu(_children: unknown, props: any) {
    const id = props?.user?.id;
    if (!id) return;
    note();
    if (!menusOf()) return;
    menu = { id, since: Date.now(), one: props.navId !== "stream-context" && inVoiceOnly(id) };
    shown.delete(id);
    for (const old of shown.keys()) if (shown.size > MENUS) shown.delete(old);
    timer ??= setTimeout(follow, FOLLOW_MS);
}
function forgetShown(id: string) {
    shown.delete(id);
    if (menu?.id === id) menu.since = Date.now();   // (only what is drawn from now on)
}

// A volume over 200 that Phoenix has nothing to send for: it was over 200 (or at 200) before.
function note() {
    const account = menusOf();
    readMenu();
    const s = menu && shown.get(menu.id);
    if (!account || !records || !menu || !s?.one) return;
    const volume = s.drawn[0][0];
    if (volume < MAX_SYNCED) return;
    const rec = records[account] ??= {}, key = `u:${menu.id}`;
    const old = Object.hasOwn(rec, key) ? rec[key] : null;
    if (volume === (old?.volume ?? MAX_SYNCED)) return;
    if (volume === MAX_SYNCED) delete rec[key];
    else rec[key] = old && !old.upTo ? { ...old, volume } : { volume, modifiedAt: String(Date.now()), upTo: true };
    save();
    watchReady();
    logger.info(`kept here what the slider shows: ${Math.round(volume)}%`);
}
// While the last menu is drawn now and then (and a little longer).
const FOLLOW_MS = 2000, FOLLOW_FOR_MS = 60_000;
function follow() {
    timer = null;
    note();
    if (!menu) return;
    const last = Math.max(menu.since, Date.now() - (shown.get(menu.id)?.drawn[0][1] ?? Infinity));
    if (Date.now() - last < FOLLOW_FOR_MS) timer = setTimeout(follow, FOLLOW_MS);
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
    if (account && records) keepShown(records[account] ??= {}, r.at200);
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

// Of the volumes Phoenix sent as 200, those that were changed in a menu whose slider showed more: the
// entry's own modified_at is from after that menu opened, and not one we were sent.
function keepShown(rec: { [key: string]: Kept; }, at200: { key: string; modifiedAt: string | null; }[]) {
    note();
    const kept: number[] = [], used = new Set<string>();
    for (const { key, modifiedAt } of at200) {
        if (modifiedAt === null) continue;
        const id = key.slice(2), s = shown.get(id), got = received.get(key);
        const old = Object.hasOwn(rec, key) ? rec[key] : null;
        if (old && compareAt(modifiedAt, old.modifiedAt) <= 0) {
            if (!old.upTo) continue;
            rec[key] = { volume: old.volume, modifiedAt };   // the entry it was kept for
            kept.push(old.volume);
            continue;
        }
        if (!s || compareAt(modifiedAt, String(s.since)) < 0 || (got && compareAt(modifiedAt, got) <= 0)) continue;
        used.add(id);
        const volume = latestIn(s.drawn, s.one);
        if (volume === undefined || volume <= MAX_SYNCED) continue;
        rec[key] = { volume, modifiedAt };
        kept.push(volume);
    }
    for (const id of used) forgetShown(id);
    if (!kept.length) return;
    save();
    watchReady();
    logger.info(`kept here what the slider showed: ${kept.map(v => `${Math.round(v)}%`).join(", ")}`);
}

// A synced settings proto 1 coming in: kept volumes put back where it is ours (see sync.ts).
// drop: which records it may drop. "all" when the proto is the account's whole settings (READY, a
// full update): records changed elsewhere and those of ids no longer in it. "stale" for a partial
// update: only the changed ones. "none" for REST answers, which may arrive after an account switch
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
    if (drop !== "none") for (const k of r.stale) { delete rec[k]; forgetShown(k.slice(2)); changed = true; }
    if (drop === "all") for (const k of Object.keys(rec)) if (!r.seen!.has(k)) { delete rec[k]; changed = true; }
    if (changed) { save(); watchReady(); }
    logger.info(`${what}: put back ${back}${r.stale.length && drop !== "none" ? `; changed elsewhere, dropped: ${r.stale.length}` : ""}`);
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
    gateway: {
        USER_SETTINGS_PROTO_UPDATE(d: any) {
            if (d?.settings?.type !== 1) return;
            if (menusOf() && menu) for (const [k, at] of stampsOf(d.settings.proto)) received.set(k, at);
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
        records = null;
        forgetMenus();
        owner = undefined;
        if (timer) clearTimeout(timer);
        timer = null;
    },
});
