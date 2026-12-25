// Pictures drawn here, so that every avatar, icon, emoji and attachment the client asks for is a real one
// and looks different from the others.
import crypto from "node:crypto";
import zlib from "node:zlib";

// A PNG; pixel(x, y) gives [r, g, b] or [r, g, b, a].
export function draw(width, height, pixel) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
        return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;   // 8 bits, RGBA
    const rows = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0, at = 0; y < height; y++) {
        rows[at++] = 0;
        for (let x = 0; x < width; x++) { const [r, g, b, a = 255] = pixel(x, y); rows[at++] = r; rows[at++] = g; rows[at++] = b; rows[at++] = a; }
    }
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(rows, { level: 3 })), chunk("IEND", Buffer.alloc(0))]);
}

// A plain square.
export const png = (size = 64, rgb = [0x58, 0x65, 0xf2]) => draw(size, size, () => rgb);

const hue = h => [0, 8, 4].map(n => { const k = (n + h / 30) % 12; return Math.round(255 * (0.5 - 0.38 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); });

// A picture that belongs to `seed`: the same text always gives the same one. round: see-through corners.
export function picture(seed, width = 128, height = width, { round = false } = {}) {
    const h = crypto.createHash("sha256").update(String(seed)).digest(), a = hue(h[0] * 360 / 256), b = hue((h[0] * 360 / 256 + 60 + h[1] % 120) % 360);
    const cx = width * (0.25 + h[2] / 512), cy = height * (0.25 + h[3] / 512), r = Math.min(width, height) * (0.15 + h[4] / 1000), stripes = 2 + h[5] % 4;
    return draw(width, height, (x, y) => {
        if (round && Math.hypot(x - width / 2 + 0.5, y - height / 2 + 0.5) > Math.min(width, height) / 2) return [0, 0, 0, 0];
        const t = (x / width + y / height) / 2;
        if (Math.hypot(x - cx, y - cy) < r) return [245, 245, 240];
        const dark = Math.floor((x / width - y / height + 1) * stripes) % 2 ? 0.8 : 1;
        return a.map((v, i) => Math.round((v * (1 - t) + b[i] * t) * dark));
    });
}

// Width and height of a PNG, so a file given by a script gets the right size in its message.
export const sizeOf = data => data.subarray(1, 4).toString() === "PNG" ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } : {};
