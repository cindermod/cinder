// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Discord's settings are protobuf messages in base64: what of them Cinder reads (cinder/activities, cinder/serverLists).
// A protobuf reader over a base64 string that decodes only the bytes it reads: skipping a
// length-delimited field costs nothing, so finding one field in READY's settings is a few dozen
// lookups, not a decode of the whole proto.
const B64_INDEX = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_INDEX["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charCodeAt(i)] = i;
const sextet = (s, i) => B64_INDEX[s.charCodeAt(i)];
export function byteAt(s, k) {
    const q = (k / 3 | 0) * 4, r = k % 3;
    if (r === 0) return sextet(s, q) << 2 | sextet(s, q + 1) >> 4;
    if (r === 1) return (sextet(s, q + 1) & 15) << 4 | sextet(s, q + 2) >> 2;
    return (sextet(s, q + 2) & 3) << 6 | sextet(s, q + 3);
}
// How many bytes a whole base64 text holds. Throws for anything else: cut short, other characters,
// padding that is missing, too long or not at the end, bits left over in the last character.
export function byteLength(s) {
    if (typeof s !== "string" || s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw new Error("not base64");
    const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
    if (pad && sextet(s, s.length - pad - 1) & (pad === 2 ? 15 : 3)) throw new Error("not base64");
    return s.length / 4 * 3 - pad;
}
// Every field number `field` between start and end: { start, end } of a length-delimited one, { value }
// of a varint. Throws when what it walks over isn't whole, or the field isn't of the wire type `wire`.
export function fieldsOf(s, field, wire, start, end) {
    let i = start;
    const found = [];
    const varint = () => {
        let r = 0, m = 1, n = 0, c;
        do {
            if (i >= end || ++n > 10) throw new Error("truncated");
            c = byteAt(s, i++); r += (c & 0x7f) * m; m *= 128;
        } while (c & 0x80);
        return r;
    };
    while (i < end) {
        const key = varint(), f = Math.floor(key / 8), w = key & 7;
        if (!f || f === field && w !== wire) throw new Error("not this message");
        if (w === 0) { const v = varint(); if (f === field) found.push({ value: v }); }
        else if (w === 2) { const len = varint(); if (f === field) found.push({ start: i, end: i + len }); i += len; }
        else if (w === 1) i += 8;
        else if (w === 5) i += 4;
        else throw new Error("unknown wire type");
        if (i > end) throw new Error("truncated");
    }
    return found;
}
