// Pictures made from a name: the same name always gives the same picture, so nothing has to be downloaded.
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const MAX = 1024;

function hsl(h, s, l) {
    const f = n => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
}

const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length);
    b.write(type, 4, "latin1");
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
};

const seed = name => createHash("sha1").update(name).digest();
const size = n => Math.max(1, Math.min(MAX, Math.round(n) || 128));

/** A PNG: a soft diagonal blend with a block pattern, like a generated avatar. */
export function png(name, w = 128, h = w) {
    w = size(w);
    h = size(h);
    const s = seed(name), hue = s[0] * 360 / 256;
    const a = hsl(hue, 0.6, 0.5), b = hsl((hue + 50) % 360, 0.7, 0.35), ink = hsl((hue + 25) % 360, 0.5, 0.85);
    const raw = Buffer.allocUnsafe(h * (1 + w * 3));
    const cell = Math.min(w, h) / 9, left = (w - cell * 5) / 2, top = (h - cell * 5) / 2;
    let at = 0;
    for (let y = 0; y < h; y++) {
        raw[at++] = 0;
        const row = Math.floor((y - top) / cell);
        for (let x = 0; x < w; x++) {
            const col = Math.floor((x - left) / cell), side = col > 2 ? 4 - col : col;
            const on = row >= 0 && row < 5 && col >= 0 && col < 5 && s[1 + row * 3 + side] & 1;
            const t = (x / w + y / h) / 2;
            for (let i = 0; i < 3; i++) raw[at++] = on ? ink[i] : a[i] + (b[i] - a[i]) * t;
        }
    }
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w);
    head.writeUInt32BE(h, 4);
    head.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

/** An animated GIF: a bar that moves over a plain ground, 8 frames. */
export function gif(name, w = 160, h = 120) {
    w = Math.min(320, size(w));
    h = Math.min(320, size(h));
    const hue = seed(name)[0] * 360 / 256;
    const u16 = n => [n & 255, n >> 8];
    const out = [Buffer.from("GIF89a"), Buffer.from([...u16(w), ...u16(h), 0xf0, 0, 0, ...hsl(hue, 0.6, 0.4), ...hsl((hue + 180) % 360, 0.8, 0.7)]),
        Buffer.from([0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0])];
    for (let f = 0; f < 8; f++) {
        out.push(Buffer.from([0x21, 0xf9, 4, 4, ...u16(12), 0, 0, 0x2c, 0, 0, 0, 0, ...u16(w), ...u16(h), 0, 2]));
        // codes stay 3 bits wide when the table is cleared before it grows
        const bits = [];
        let word = 0, have = 0, run = 0;
        const code = c => {
            word |= c << have;
            for (have += 3; have >= 8; have -= 8, word >>= 8) bits.push(word & 255);
        };
        code(4);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            if (run === 2) {
                code(4);
                run = 0;
            }
            code((x * 8 / w + y * 8 / h + f) % 8 < 2 ? 1 : 0);
            run++;
        }
        code(5);
        if (have) bits.push(word & 255);
        for (let i = 0; i < bits.length; i += 255) {
            const part = bits.slice(i, i + 255);
            out.push(Buffer.from([part.length, ...part]));
        }
        out.push(Buffer.from([0]));
    }
    out.push(Buffer.from([0x3b]));
    return Buffer.concat(out);
}
