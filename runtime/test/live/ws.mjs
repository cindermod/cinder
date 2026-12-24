// The server's half of a WebSocket (RFC 6455): enough for one client that behaves.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

/** Answers an upgrade request. Emits "message" (Buffer, isText) and "close" (code). */
export function accept(req, socket, first) {
    const key = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    const ws = new Socket(socket);
    if (first?.length) setImmediate(() => ws.read(first));
    return ws;
}

export function frame(op, data, mask) {
    const n = data.length, bit = mask ? 128 : 0;
    let head;
    if (n < 126) head = Buffer.from([128 | op, bit | n]);
    else if (n < 65536) head = Buffer.from([128 | op, bit | 126, n >> 8, n & 255]);
    else {
        head = Buffer.alloc(10);
        head[0] = 128 | op;
        head[1] = bit | 127;
        head.writeBigUInt64BE(BigInt(n), 2);
    }
    return mask ? Buffer.concat([head, mask, Buffer.from(data.map((b, i) => b ^ mask[i & 3]))]) : Buffer.concat([head, data]);
}

export class Socket extends EventEmitter {
    #left = Buffer.alloc(0);
    #parts = [];
    #kind = 0;
    open = true;

    constructor(socket) {
        super();
        this.socket = socket;
        socket.setNoDelay?.(true);
        socket.on("data", d => this.read(d));
        socket.on("error", () => this.#ended(1006));
        socket.on("close", () => this.#ended(1006));
    }

    #ended(code) {
        if (!this.open) return;
        this.open = false;
        this.emit("close", code);
    }

    read(data) {
        let b = this.#left.length ? Buffer.concat([this.#left, data]) : data;
        while (b.length >= 2) {
            const op = b[0] & 15, masked = b[1] & 128;
            let n = b[1] & 127, at = 2;
            if (n === 126) {
                if (b.length < 4) break;
                n = b.readUInt16BE(2);
                at = 4;
            } else if (n === 127) {
                if (b.length < 10) break;
                n = Number(b.readBigUInt64BE(2));
                at = 10;
            }
            if (b.length < at + (masked ? 4 : 0) + n) break;
            const mask = masked ? b.subarray(at, at += 4) : null;
            const body = Buffer.from(b.subarray(at, at + n));
            if (mask) for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
            const last = b[0] & 128;
            b = b.subarray(at + n);
            if (op === 8) {
                const code = n >= 2 ? body.readUInt16BE(0) : 1005;
                this.close(code === 1005 ? 1000 : code);
                this.#ended(code);
            } else if (op === 9) this.#write(10, body);
            else if (op !== 10) {
                if (op) this.#kind = op;
                this.#parts.push(body);
                if (last) {
                    const whole = this.#parts.length === 1 ? body : Buffer.concat(this.#parts);
                    this.#parts = [];
                    this.emit("message", whole, this.#kind === 1);
                }
            }
        }
        this.#left = b;
    }

    #write(op, data) {
        if (this.open && this.socket.writable) this.socket.write(frame(op, data));
    }

    send(data) {
        typeof data === "string" ? this.#write(1, Buffer.from(data)) : this.#write(2, data);
    }

    close(code = 1000) {
        const b = Buffer.alloc(2);
        b.writeUInt16BE(code);
        this.#write(8, b);
        this.socket.end();
    }
}
