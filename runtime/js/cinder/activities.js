// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What plugins need that add an activity of their own to the presence Discord sends (CustomRPC,
// MusicRichPresence): Discord's asset lookup and its "Share your detected activities" setting.
import { RestAPI } from "cinder/rest";

// ---- Discord's fetchAssetIds (ApplicationAssetUtils) ------------------------------------------------
export const isLink = key => key.startsWith("http:") || key.startsWith("https:");
// A link with a host and a path: a half-typed one is not sent to Discord.
const isWholeLink = key => /^https?:\/\/[^/\s]+\.[^/\s]+\/\S+$/.test(key);
const MAX_FAILED = 500;

// resolve(applicationId, key): what Discord wants as an activity's image. A link becomes "mp:<path>"
// (one POST /applications/:id/external-assets; a failed link is not asked for again until Discord
// restarts), the name of an application's asset its id. cache: { get(key), set(key, path) }, where
// resolved links are kept. known(applicationId, name): the asset's id if it was looked up already.
export function assetResolver(cache) {
    const failed = new Set();
    const byApp = new Map();   // application id -> { name: asset }

    async function fetchAppAssets(appId) {
        const { body } = await RestAPI.get({ url: `/oauth2/applications/${appId}/assets` });
        const byName = {};
        for (const asset of Array.isArray(body) ? body : []) if (asset?.name) byName[asset.name] = asset;
        byApp.set(appId, byName);
        return byName;
    }

    async function resolve(appId, key) {
        if (isLink(key)) {
            const cacheKey = `${appId} ${key}`;
            const cached = cache.get(cacheKey);
            if (cached) return `mp:${cached}`;
            if (failed.has(cacheKey)) throw new Error("image link not resolved earlier");
            if (!isWholeLink(key)) throw new Error("not a whole image link");
            try {
                const { body } = await RestAPI.post({ url: `/applications/${appId}/external-assets`, body: { urls: [key] } });
                const path = (Array.isArray(body) ? body : []).find(a => a?.url === key)?.external_asset_path;
                if (!path) throw new Error("no external asset for an image link");
                cache.set(cacheKey, path);
                return `mp:${path}`;
            } catch (e) {
                if (failed.size >= MAX_FAILED) failed.clear();
                failed.add(cacheKey);
                throw e;
            }
        }
        // An asset name: the application's asset id, fetched again once when it is not there.
        let assets = byApp.get(appId);
        const fresh = !assets;
        assets ??= await fetchAppAssets(appId);
        if (!assets[key] && !fresh) assets = await fetchAppAssets(appId);
        return assets[key]?.id ?? null;
    }

    return { resolve, known: (appId, key) => byApp.get(appId)?.[key]?.id };
}

// ---- Activity Sharing -------------------------------------------------------------------------------
const PRELOADED_STATUS = 11, STATUS_SHOW_CURRENT_GAME = 3;

// A protobuf reader over a base64 string that decodes only the bytes it reads: skipping a
// length-delimited field costs nothing, so finding one field in READY's settings is a few dozen
// lookups, not a decode of the whole proto.
const B64_INDEX = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_INDEX["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charCodeAt(i)] = i;
function sextet(s, i) {
    const c = s.charCodeAt(i), v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) throw new Error("not base64");
    return v;
}
function byteAt(s, k) {
    const q = (k / 3 | 0) * 4, r = k % 3;
    if (r === 0) return sextet(s, q) << 2 | sextet(s, q + 1) >> 4;
    if (r === 1) return (sextet(s, q + 1) & 15) << 4 | sextet(s, q + 2) >> 2;
    return (sextet(s, q + 2) & 3) << 6 | sextet(s, q + 3);
}
const byteLength = s => { let n = s.length; while (n && s.charCodeAt(n - 1) === 61) n--; return n * 3 >> 2; };
// Every field number `field` (wire type `wire`) between start and end: { start, end } of a
// length-delimited one, { value } of a varint. Throws when what it walks over isn't whole.
function fieldsOf(s, field, wire, start, end) {
    let i = start;
    const found = [];
    const varint = () => { let r = 0, m = 1, c; do { if (i >= end) throw new Error("truncated"); c = byteAt(s, i++); r += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return r; };
    while (i < end) {
        const key = varint(), f = Math.floor(key / 8), w = key & 7;
        if (w === 0) { const v = varint(); if (f === field && w === wire) found.push({ value: v }); }
        else if (w === 2) { const len = varint(); if (f === field && w === wire) found.push({ start: i, end: i + len }); i += len; }
        else if (w === 1) i += 8;
        else if (w === 5) i += 4;
        else throw new Error("unknown wire type");
        if (i > end) throw new Error("truncated");
    }
    return found;
}
// status.showCurrentGame (a BoolValue) of a PreloadedUserSettings proto: true or false, undefined when
// the proto is whole and says nothing about it, null when it can't be read. Never take null for on.
export function showCurrentGameOf(base64) {
    try {
        // Discord's base64 is padded, so another length was cut short.
        if (typeof base64 !== "string" || !base64 || base64.length % 4) return null;
        // A field that is there more than once counts as one, as protobuf merges them.
        const inside = (parts, field, wire) => parts.flatMap(p => fieldsOf(base64, field, wire, p.start, p.end));
        const all = [{ start: 0, end: byteLength(base64) }];
        const game = inside(inside(all, PRELOADED_STATUS, 2), STATUS_SHOW_CURRENT_GAME, 2);
        if (!game.length) return undefined;
        return Boolean(inside(game, 1, 0).at(-1)?.value);   // BoolValue: false is an empty message
    } catch { return null; }
}
