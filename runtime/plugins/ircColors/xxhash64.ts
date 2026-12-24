/*
 * XXH64 with seed 0 over a string's UTF-8 bytes: what Vencord's IrcColors gets from
 * @intrnl/xxhash64, so everyone has the same colour as there. Written from the algorithm's
 * description (https://github.com/Cyan4973/xxHash/blob/dev/doc/xxhash_spec.md).
 */

const M = (1n << 64n) - 1n;
const P1 = 0x9E3779B185EBCA87n, P2 = 0xC2B2AE3D27D4EB4Fn, P3 = 0x165667B19E3779F9n, P4 = 0x85EBCA77C2B2AE63n, P5 = 0x27D4EB2F165667C5n;

const mul = (a: bigint, b: bigint) => a * b & M;
const rotl = (x: bigint, n: bigint) => (x << n | x >> 64n - n) & M;
const round = (acc: bigint, lane: bigint) => mul(rotl(acc + mul(lane, P2) & M, 31n), P1);

export function hash(text: string): bigint {
    const b = new TextEncoder().encode(text), n = b.length;
    const read = (at: number, size: number) => {
        let v = 0n;
        for (let i = size - 1; i >= 0; i--) v = v << 8n | BigInt(b[at + i]);
        return v;
    };

    let i = 0, h: bigint;
    if (n >= 32) {
        const acc = [P1 + P2 & M, P2, 0n, M + 1n - P1];
        for (; i + 32 <= n; i += 32)
            for (let k = 0; k < 4; k++) acc[k] = round(acc[k], read(i + k * 8, 8));
        h = rotl(acc[0], 1n) + rotl(acc[1], 7n) + rotl(acc[2], 12n) + rotl(acc[3], 18n) & M;
        for (const a of acc) h = mul(h ^ round(0n, a), P1) + P4 & M;
    } else {
        h = P5;
    }
    h = h + BigInt(n) & M;
    for (; i + 8 <= n; i += 8) h = mul(rotl(h ^ round(0n, read(i, 8)), 27n), P1) + P4 & M;
    if (i + 4 <= n) {
        h = mul(rotl(h ^ mul(read(i, 4), P1), 23n), P2) + P3 & M;
        i += 4;
    }
    for (; i < n; i++) h = mul(rotl(h ^ mul(BigInt(b[i]), P5), 11n), P1);
    h = mul(h ^ h >> 33n, P2);
    h = mul(h ^ h >> 29n, P3);
    return h ^ h >> 32n;
}
