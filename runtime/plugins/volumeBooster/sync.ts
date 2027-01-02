/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * VolumeBooster's synced volumes: PreloadedUserSettings (settings proto 1) field 16,
 * audio_context_settings { map<fixed64, AudioContextSetting> user = 1; ... stream = 2; },
 * AudioContextSetting { bool muted = 1; float volume = 2; fixed64 modified_at = 3; ... }.
 *
 * Vencord keeps volumes over 200% out of what it syncs to Discord (capped to 200) and keeps the
 * local value over 200 when the synced 200 comes back. Here the same, on the base64 protos Phoenix
 * sends and receives. Every change is a float written in place (same length, so every other byte
 * of the proto, unknown fields and order included, stays as it was); a proto that does not parse
 * strictly is left alone. Pure functions: index.ts wires them to the requests and events.
 */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const CANONICAL = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Strict: only canonical, padded base64 (what Discord and Phoenix send); else null.
export function decodeB64(s: unknown): Uint8Array | null {
    if (typeof s !== "string" || !CANONICAL.test(s)) return null;
    const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
    const out = new Uint8Array(s.length / 4 * 3 - pad);
    let acc = 0, bits = 0, n = 0;
    for (let i = 0; i < s.length - pad; i++) {
        acc = (acc << 6) | B64.indexOf(s[i]);
        bits += 6;
        if (bits >= 8) { bits -= 8; out[n++] = (acc >> bits) & 0xff; }
    }
    // Leftover bits must be zero ("AAF=" is not how 00 01 is written).
    return n === out.length && (acc & ((1 << bits) - 1)) === 0 ? out : null;
}

export function encodeB64(b: Uint8Array): string {
    let s = "";
    for (let i = 0; i < b.length; i += 3) {
        const x = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
        s += B64[(x >> 18) & 63] + B64[(x >> 12) & 63] + (i + 1 < b.length ? B64[(x >> 6) & 63] : "=") + (i + 2 < b.length ? B64[x & 63] : "=");
    }
    return s;
}

export interface Entry {
    key: string;              // "u:<user id>" or "s:<stream owner id>"
    volume: number | null;    // null: the entry has no volume (the default); else its last volume field
    volumeAt: number;         // offset of that field's 4 bytes, -1 when none
    volumes: { at: number; v: number; }[];   // every volume field in it (a repeated scalar: the last counts)
    modifiedAt: string | null;
    last: boolean;            // the last entry for its key (protobuf map: the one that counts)
}

class Bad extends Error { }

const MAX_FIELD = 2 ** 29 - 1;

// One message's fields, checked against `end`: [{ field, wt, start, end }] (start/end: the value).
// Strict: a varint of more than 64 bits, a field number out of range or a wire type these messages
// can't have (groups, 6, 7) is an error, as for Discord's own decoder.
function fields(b: Uint8Array, start: number, end: number) {
    const out: { field: number; wt: number; start: number; end: number; }[] = [];
    let i = start;
    const varint = () => {
        let v = 0, m = 1;
        for (let n = 0; ; n++) {
            if (i >= end || n >= 10) throw new Bad("varint");
            const x = b[i++];
            if (n === 9 && x > 1) throw new Bad("varint over 64 bits");
            v += (x & 0x7f) * m;
            m *= 128;
            if (!(x & 0x80)) return v;
        }
    };
    while (i < end) {
        const key = varint(), field = Math.floor(key / 8), wt = key % 8;
        if (field < 1 || field > MAX_FIELD) throw new Bad("field number");
        let start = i;
        if (wt === 0) varint();
        else if (wt === 1) i += 8;
        else if (wt === 5) i += 4;
        else if (wt === 2) { const len = varint(); start = i; i += len; }
        else throw new Bad(`wire type ${wt}`);
        if (i > end) throw new Bad("past the end");
        out.push({ field, wt, start, end: i });
    }
    return out;
}

const u64 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, true).toString();

// Every AudioContextSetting in field 16 (every occurrence: protobuf merges repeated messages, and
// for a key given twice the later entry counts: `last`). Throws on anything that doesn't parse.
export function audioContexts(b: Uint8Array): Entry[] {
    const out: Entry[] = [];
    for (const f of fields(b, 0, b.length)) {
        if (f.field !== 16) continue;
        if (f.wt !== 2) throw new Bad("field 16 not a message");
        for (const m of fields(b, f.start, f.end)) {
            if (m.field !== 1 && m.field !== 2) continue;
            if (m.wt !== 2) throw new Bad("map entry not a message");
            let id = "0", entry: Entry | null = null;
            for (const kv of fields(b, m.start, m.end)) {
                if (kv.field === 1) {
                    if (kv.wt !== 1) throw new Bad("map key not fixed64");
                    id = u64(b, kv.start);
                } else if (kv.field === 2) {
                    if (kv.wt !== 2) throw new Bad("map value not a message");
                    // A value given twice in one entry is merged (protobuf merges a repeated message
                    // field), so its fields add up; another entry for the key replaces it (`last`).
                    entry ??= { key: "", volume: null, volumeAt: -1, volumes: [], modifiedAt: null, last: false };
                    for (const s of fields(b, kv.start, kv.end)) {
                        if (s.field === 1 || s.field === 4) {   // muted, soundboard_muted
                            if (s.wt !== 0) throw new Bad("a muted flag not a varint");
                        } else if (s.field === 2) {
                            if (s.wt !== 5) throw new Bad("volume not a float");
                            const v = new DataView(b.buffer, b.byteOffset + s.start, 4).getFloat32(0, true);
                            if (!Number.isFinite(v)) throw new Bad("volume not finite");
                            entry.volumes.push({ at: s.start, v });
                            entry.volumeAt = s.start;
                            entry.volume = v;
                        } else if (s.field === 3) {
                            if (s.wt !== 1) throw new Bad("modified_at not fixed64");
                            entry.modifiedAt = u64(b, s.start);
                        }
                    }
                }
            }
            if (entry) out.push({ ...entry, key: `${m.field === 1 ? "u" : "s"}:${id}` });
        }
    }
    const seen = new Set<string>();
    for (let k = out.length - 1; k >= 0; k--) if (!seen.has(out[k].key)) { seen.add(out[k].key); out[k].last = true; }
    return out;
}

function parse(b64: unknown): { bytes: Uint8Array; entries: Entry[]; } | null {
    const bytes = decodeB64(b64);
    if (!bytes) return null;
    try {
        return { bytes, entries: audioContexts(bytes) };
    } catch (e) {
        if (e instanceof Bad || e instanceof RangeError) return null;
        throw e;
    }
}
const setF32 = (b: Uint8Array, at: number, v: number) => new DataView(b.buffer, b.byteOffset + at, 4).setFloat32(0, v, true);

// Two modified_at (fixed64, as decimal strings): -1, 0 or 1, exactly.
export function compareAt(a: string, b: string) {
    const x = BigInt(a), y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

export const MAX_SYNCED = 200;
export interface Capped { key: string; volume: number; modifiedAt: string | null; }

// What Phoenix syncs: every volume over 200 sent as 200 (Vencord's sync patch), every occurrence
// (every entry for a key, every volume field in an entry).
// proto: the new base64, or null when nothing changed (send the original as it is); ok: false when
// it didn't parse (sent as it is too). capped: the keys whose value (their last entry) was over
// 200, with it. at200: those Phoenix itself sent as 200 (a boosted one is among them: Phoenix caps
// it before it gets here, and index.ts looks up what its slider showed).
export function capOutgoing(b64: unknown): { proto: string | null; capped: Capped[]; at200: { key: string; modifiedAt: string | null; }[]; ok: boolean; } {
    const p = parse(b64);
    if (!p) return { proto: null, capped: [], at200: [], ok: false };
    const capped: Capped[] = [], at200: { key: string; modifiedAt: string | null; }[] = [];
    let changed = false;
    for (const e of p.entries) {
        for (const f of e.volumes) if (f.v > MAX_SYNCED) { setF32(p.bytes, f.at, MAX_SYNCED); changed = true; }
        if (e.volume === null || !e.last) continue;
        if (e.volume > MAX_SYNCED) capped.push({ key: e.key, volume: e.volume, modifiedAt: e.modifiedAt });
        else if (e.volume === MAX_SYNCED) at200.push({ key: e.key, modifiedAt: e.modifiedAt });
    }
    return { proto: changed ? encodeB64(p.bytes) : null, capped, at200, ok: true };
}

// upTo: kept without having seen what was synced (Phoenix doesn't send a change from one volume over
// 200 to another, both are 200 to it); modifiedAt is then the time it was seen, and the entry is ours
// when it isn't newer than that.
export interface Kept { volume: number; modifiedAt: string; upTo?: boolean; }

export type Drawn = [volume: number, ms: number][];   // newest first; ms: how long ago

// The boosted volume the menu's sliders showed last, as of the newest frame in `drawn`. A user who
// streams has two sliders in one menu, drawn in the same frame: `other` is what the other one is
// known to be at. undefined: none over 200, or it can't be told which.
const FRAME_MS = 4;
export function boostedIn(drawn: Drawn, other?: number): number | undefined {
    const over = drawn.filter(d => d[1] - drawn[0][1] <= FRAME_MS && d[0] > MAX_SYNCED).map(d => d[0]);
    const left = over.length > 1 && other !== undefined ? over.filter(v => Math.abs(v - other) > 0.01) : over;
    return left.length === 1 ? left[0] : undefined;
}

// The volume a single slider shows now, if it was over 200 at some point of `drawn`; undefined: two
// sliders in the newest frame, or never over 200.
export function latestIn(drawn: Drawn): number | undefined {
    if (!drawn.some(d => d[0] > MAX_SYNCED)) return;
    return drawn.filter(d => d[1] - drawn[0][1] <= FRAME_MS).length === 1 ? drawn[0][0] : undefined;
}

// What Phoenix receives: an entry synced as 200 whose modified_at is the one sent with a capped
// volume gets that volume back. Only a key's last entry counts. stale: records whose entry is
// newer (changed elsewhere since: theirs wins); an older one (a late echo) changes nothing. seen:
// every key in the proto (for dropping records of ids gone). settled: the modified_at of the entries
// whose record was only known up to a time.
export function restoreIncoming(b64: unknown, records: { [key: string]: Kept; }) {
    const p = parse(b64);
    if (!p) return { proto: null as string | null, restored: [] as string[], stale: [] as string[], settled: {} as { [key: string]: string; }, seen: null as Set<string> | null, ok: false };
    const restored: string[] = [], stale: string[] = [];
    const settled: { [key: string]: string; } = {};
    const seen = new Set<string>();
    for (const e of p.entries) {
        seen.add(e.key);
        if (!e.last) continue;
        const r = Object.hasOwn(records, e.key) ? records[e.key] : null;
        if (!r || e.modifiedAt === null) continue;
        const order = compareAt(e.modifiedAt, r.modifiedAt);
        if (order > 0) stale.push(e.key);
        else if ((order === 0 || r.upTo) && e.volume === MAX_SYNCED && r.volume > MAX_SYNCED) {
            setF32(p.bytes, e.volumeAt, r.volume);
            restored.push(e.key);
            if (r.upTo) settled[e.key] = e.modifiedAt;
        }
    }
    return { proto: restored.length ? encodeB64(p.bytes) : null, restored, stale, settled, seen, ok: true };
}
