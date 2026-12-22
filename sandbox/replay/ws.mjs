// The server side of a WebSocket, with the gateway's stream compression (one zlib or zstd stream over
// the whole connection, flushed after each message).
import crypto from "node:crypto";
import zlib from "node:zlib";

const COMPRESS = {
    "zlib-stream": () => [zlib.createDeflate(), zlib.constants.Z_SYNC_FLUSH],
    "zstd-stream": () => [zlib.createZstdCompress(), zlib.constants.ZSTD_e_flush],
};

export class Socket {
    // onText(text) for each message, onClose() once.
    constructor(req, socket, head, { compress, onText, onClose }) {
        this.socket = socket;
        this.open = true;
        this.queue = Promise.resolve();   // messages leave in the order they were sent
        const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        if (compress) {
            const make = COMPRESS[compress];
            if (!make) throw new Error(`the client asks for an unknown compression: ${compress}`);
            [this.stream, this.flush] = make();
            this.chunks = [];
            this.stream.on("data", c => this.chunks.push(c));
        }
        let buf = head?.length ? head : Buffer.alloc(0), text = [];
        const read = data => {
            buf = Buffer.concat([buf, data]);
            for (;;) {
                if (buf.length < 2) return;
                const op = buf[0] & 15, fin = buf[0] & 128, masked = buf[1] & 128;
                let len = buf[1] & 127, at = 2;
                if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
                else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
                if (buf.length < at + (masked ? 4 : 0) + len) return;
                const mask = masked ? buf.subarray(at, at += 4) : null;
                const body = Buffer.from(buf.subarray(at, at + len));
                if (mask) for (let i = 0; i < len; i++) body[i] ^= mask[i & 3];
                buf = buf.subarray(at + len);
                if (op === 8) return this.close();
                if (op === 9) { this.frame(10, body); continue; }
                if (op > 2) continue;
                text.push(body);
                if (fin) { const whole = Buffer.concat(text).toString(); text = []; onText(whole); }
            }
        };
        socket.on("data", read);
        socket.on("error", () => { });
        socket.on("close", () => { this.open = false; this.stream?.destroy(); onClose?.(); });
        if (buf.length) read(Buffer.alloc(0));
    }

    frame(op, body) {
        if (!this.open) return;
        const n = body.length;
        const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
        head[0] = 128 | op;
        if (n < 126) head[1] = n;
        else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); }
        else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
        this.socket.write(Buffer.concat([head, body]));
    }

    // Resolves when the message has left.
    send(text) {
        return this.queue = this.queue.then(async () => {
            if (!this.open) return;
            if (!this.stream) return this.frame(1, Buffer.from(text));
            await new Promise(done => { this.stream.write(text); this.stream.flush(this.flush, done); });
            await new Promise(setImmediate);   // the last chunks are handed over after flush's callback
            this.frame(2, Buffer.concat(this.chunks.splice(0)));
        });
    }

    close(code = 1000) {
        if (!this.open) return;
        this.frame(8, Buffer.from([code >> 8, code & 255]));
        this.open = false;
        this.socket.end();
    }
}
