/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/intlHash.ts, from discord-intl (https://github.com/discord/discord-intl, MIT,
// Copyright 2024 Discord, Inc.). The six characters Discord's web client files a text under: the first
// bytes of the name's XXH64 (https://github.com/Cyan4973/xxHash/blob/dev/doc/xxhash_spec.md), in Base64.
const TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const M = (1n << 64n) - 1n;
const P1 = 11400714785074694791n, P2 = 14029467366897019727n, P3 = 1609587929392839161n, P4 = 9650029242287828579n, P5 = 2870177450012600261n;
const rotl = (x, r) => (x << r | x >> 64n - r) & M;
const round = (acc, lane) => rotl(acc + lane * P2 & M, 31n) * P1 & M;

export function xxh64(bytes) {
    const n = bytes.length;
    const read = (i, count) => { let r = 0n; for (let k = count - 1; k >= 0; k--) r = r << 8n | BigInt(bytes[i + k]); return r; };
    let i = 0, h;
    if (n >= 32) {
        const v = [P1 + P2 & M, P2, 0n, M + 1n - P1];
        for (; i + 32 <= n; i += 32) for (let k = 0; k < 4; k++) v[k] = round(v[k], read(i + k * 8, 8));
        h = rotl(v[0], 1n) + rotl(v[1], 7n) + rotl(v[2], 12n) + rotl(v[3], 18n) & M;
        for (const lane of v) h = (h ^ round(0n, lane)) * P1 + P4 & M;
    } else h = P5;
    h = h + BigInt(n) & M;
    for (; i + 8 <= n; i += 8) h = rotl(h ^ round(0n, read(i, 8)), 27n) * P1 + P4 & M;
    if (i + 4 <= n) { h = rotl(h ^ read(i, 4) * P1 & M, 23n) * P2 + P3 & M; i += 4; }
    for (; i < n; i++) h = rotl(h ^ BigInt(bytes[i]) * P5 & M, 11n) * P1 & M;
    h = (h ^ h >> 33n) * P2 & M;
    h = (h ^ h >> 29n) * P3 & M;
    return h ^ h >> 32n;
}

export function runtimeHashMessageKey(key) {
    const hash = xxh64(new TextEncoder().encode(key));
    const b = [0n, 8n, 16n, 24n, 32n].map(shift => Number(hash >> shift & 255n));   // the lowest byte first
    const at = i => TABLE[i & 63];
    return at(b[0] >> 2) + at(b[0] << 4 | b[1] >> 4) + at(b[1] << 2 | b[2] >> 6) + at(b[2]) + at(b[3] >> 2) + at(b[3] << 4 | b[4] >> 4);
}
