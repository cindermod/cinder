// decodeImage(ArrayBuffer): { width, height, data }, the first picture of a PNG, JPEG, GIF or BMP as RGBA bytes with
// straight alpha, or null. The plugin waits for it, so a system half has to answer at once:
//   to it:    decode(base64) -> { width, height, data: base64 } or null
import { fromBase64, toBase64 } from "./lib/bytes.js";

const LARGEST = 64 << 20;   // as on desktop (core/js.cpp)
export default host => ({
    onlySystem: true,
    native: {
        decodeImage(buffer) {
            if (!(buffer?.byteLength > 0 && buffer.byteLength <= LARGEST)) return null;
            const image = host.send("decode", toBase64(buffer));
            if (!image || typeof image.data !== "string") return null;
            const data = fromBase64(image.data);
            return data.byteLength === image.width * image.height * 4 ? { width: image.width, height: image.height, data } : null;
        },
    },
});
