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
    volume: number | null;    // null: the entry has no volume (the default)
    volumeAt: number;         // offset of the volume's 4 bytes, -1 when none
    modifiedAt: string | null;
}

class Bad extends Error { }

// One message's fields, checked against `end`: [{ field, wt, start, end }] (start/end: the value).
function fields(b: Uint8Array, start: number, end: number) {
    const out: { field: number; wt: number; start: number; end: number; }[] = [];
    let i = start;
    const varint = () => {
        let v = 0, m = 1;
        for (let n = 0; ; n++) {
            if (i >= end || n >= 10) throw new Bad("varint");
            const x = b[i++];
            v += (x & 0x7f) * m;
            m *= 128;
            if (!(x & 0x80)) return v;
        }
    };
    while (i < end) {
        const key = varint(), field = Math.floor(key / 8), wt = key % 8;
        if (field < 1) throw new Bad("field 0");
        let start = i;
        if (wt === 0) varint();
        else if (wt === 1) i += 8;
        else if (wt === 5) i += 4;
        else if (wt === 2) { const len = varint(); start = i; i += len; }
        else throw new Bad(`wire type ${wt}`);   // groups (3, 4) and 6, 7: not in these messages
        if (i > end) throw new Bad("past the end");
        out.push({ field, wt, start, end: i });
    }
    return out;
}

const u64 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, true).toString();

// Every AudioContextSetting in field 16 (every occurrence: protobuf merges repeated messages).
// Throws on anything that doesn't parse.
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
                    entry = { key: "", volume: null, volumeAt: -1, modifiedAt: null };
                    for (const s of fields(b, kv.start, kv.end)) {
                        if (s.field === 2) {
                            if (s.wt !== 5) throw new Bad("volume not a float");
                            entry.volumeAt = s.start;
                            entry.volume = new DataView(b.buffer, b.byteOffset + s.start, 4).getFloat32(0, true);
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

export const MAX_SYNCED = 200;
export interface Capped { key: string; volume: number; modifiedAt: string | null; }

// What Phoenix syncs: every volume over 200 sent as 200 (Vencord's sync patch). proto: the new
// base64, or null when nothing changed (send the original as it is); ok: false when it didn't
// parse (sent as it is too). at200: entries Phoenix itself sent as 200 (for the log: if a boosted
// volume shows up here, Phoenix capped it before it got here).
export function capOutgoing(b64: unknown): { proto: string | null; capped: Capped[]; at200: string[]; ok: boolean; } {
    const p = parse(b64);
    if (!p) return { proto: null, capped: [], at200: [], ok: false };
    const capped: Capped[] = [], at200: string[] = [];
    for (const e of p.entries)
        if (e.volume === MAX_SYNCED) at200.push(e.key);
        else if (e.volume !== null && e.volume > MAX_SYNCED) {
            capped.push({ key: e.key, volume: e.volume, modifiedAt: e.modifiedAt });
            setF32(p.bytes, e.volumeAt, MAX_SYNCED);
        }
    return { proto: capped.length ? encodeB64(p.bytes) : null, capped, at200, ok: true };
}

export interface Kept { volume: number; modifiedAt: string | null; }

// What Phoenix receives: an entry synced as 200 whose modified_at is the one sent with a capped
// volume gets that volume back. stale: records whose entry now has another modified_at (changed
// elsewhere since: theirs wins); seen: every key in the proto (for dropping records of ids gone).
export function restoreIncoming(b64: unknown, records: { [key: string]: Kept; }) {
    const p = parse(b64);
    if (!p) return { proto: null as string | null, restored: [] as string[], stale: [] as string[], seen: null as Set<string> | null, ok: false };
    const restored: string[] = [], stale: string[] = [];
    const seen = new Set<string>();
    for (const e of p.entries) {
        seen.add(e.key);
        const r = Object.hasOwn(records, e.key) ? records[e.key] : null;
        if (!r) continue;
        if (r.modifiedAt === null || e.modifiedAt !== r.modifiedAt) { stale.push(e.key); continue; }
        if (e.volume === MAX_SYNCED && r.volume > MAX_SYNCED) {
            setF32(p.bytes, e.volumeAt, r.volume);
            restored.push(e.key);
        }
    }
    return { proto: restored.length ? encodeB64(p.bytes) : null, restored, stale, seen, ok: true };
}
