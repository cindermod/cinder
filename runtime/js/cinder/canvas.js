// A small 2D canvas for plugins (Phoenix has no DOM, so no <canvas>): enough for what Vencord's
// image plugins draw. loadImage() decodes PNG, JPEG, GIF (first frame) or BMP (Windows: WIC;
// Linux: stb_image, and WebP with libwebp when installed).
//
//   const img = await loadImage("https://cdn.discordapp.com/avatars/.../x.png?size=256");
//   const c = new Canvas(128, 128);
//   c.drawImage(img, 10, 10, 100, 100);      // scaled with bilinear filtering, alpha "source-over"
//   const { data } = c.getImageData(0, 0, 128, 128);   // RGBA bytes, as on the web
const N = globalThis.__native;

// An image: { width, height, data: Uint8ClampedArray (RGBA, straight alpha) }.
export function decodeImage(bytes) {
    const buf = bytes instanceof ArrayBuffer ? bytes : bytes?.buffer?.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const r = buf && N.decodeImage(buf);
    if (!r) throw new Error("Could not decode the image (PNG, JPEG, GIF or BMP)");
    return { width: r.width, height: r.height, data: new Uint8ClampedArray(r.data) };
}

// Loads an image from a URL (fetch), an ArrayBuffer / typed array, or a { data } file object.
export async function loadImage(source) {
    if (typeof source === "string") {
        const res = await fetch(source);
        if (!res.ok) throw new Error(`An error occurred while loading ${source}: HTTP ${res.status}`);
        return decodeImage(await res.arrayBuffer());
    }
    return decodeImage(source?.data ?? source);
}

export class Canvas {
    constructor(width, height) {
        this.width = width | 0;
        this.height = height | 0;
        this.data = new Uint8ClampedArray(this.width * this.height * 4);
    }

    clearRect(x = 0, y = 0, w = this.width, h = this.height) {
        const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(this.width, Math.ceil(x + w)), y1 = Math.min(this.height, Math.ceil(y + h));
        for (let yy = y0; yy < y1; yy++) this.data.fill(0, (yy * this.width + x0) * 4, (yy * this.width + x1) * 4);
    }

    // drawImage(img, dx, dy) or drawImage(img, dx, dy, dw, dh): source-over with bilinear sampling.
    drawImage(img, dx, dy, dw = img.width, dh = img.height) {
        if (!img?.data || dw <= 0 || dh <= 0) return;
        const { width: sw, height: sh, data: src } = img;
        const out = this.data, W = this.width;
        const x0 = Math.max(0, Math.floor(dx)), y0 = Math.max(0, Math.floor(dy));
        const x1 = Math.min(this.width, Math.ceil(dx + dw)), y1 = Math.min(this.height, Math.ceil(dy + dh));
        const sx = sw / dw, sy = sh / dh;
        for (let y = y0; y < y1; y++) {
            const fy = Math.min(sh - 1, Math.max(0, (y + 0.5 - dy) * sy - 0.5));
            const ya = Math.floor(fy), yb = Math.min(sh - 1, ya + 1), ty = fy - ya;
            for (let x = x0; x < x1; x++) {
                const fx = Math.min(sw - 1, Math.max(0, (x + 0.5 - dx) * sx - 0.5));
                const xa = Math.floor(fx), xb = Math.min(sw - 1, xa + 1), tx = fx - xa;
                // bilinear on premultiplied colour
                let r = 0, g = 0, b = 0, a = 0;
                for (const [px, py, wgt] of [[xa, ya, (1 - tx) * (1 - ty)], [xb, ya, tx * (1 - ty)], [xa, yb, (1 - tx) * ty], [xb, yb, tx * ty]]) {
                    if (!wgt) continue;
                    const i = (py * sw + px) * 4, al = src[i + 3] / 255 * wgt;
                    r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; a += al;
                }
                if (a <= 0) continue;
                const o = (y * W + x) * 4, da = out[o + 3] / 255, oa = a + da * (1 - a);
                out[o] = (r + out[o] * da * (1 - a)) / oa;
                out[o + 1] = (g + out[o + 1] * da * (1 - a)) / oa;
                out[o + 2] = (b + out[o + 2] * da * (1 - a)) / oa;
                out[o + 3] = oa * 255;
            }
        }
    }

    getImageData(x, y, w, h) {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let yy = 0; yy < h; yy++) {
            const sy = y + yy;
            if (sy < 0 || sy >= this.height) continue;
            for (let xx = 0; xx < w; xx++) {
                const sx = x + xx;
                if (sx < 0 || sx >= this.width) continue;
                data.set(this.data.subarray((sy * this.width + sx) * 4, (sy * this.width + sx) * 4 + 4), (yy * w + xx) * 4);
            }
        }
        return { width: w, height: h, data };
    }
}
