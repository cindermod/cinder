// Erlang's external term format, as much of it as the client's gateway uses. JSON-like values in and out:
// atoms true/false/nil and maps, lists, binaries, numbers. BigInts go out as integers.
export function encode(value) {
    const parts = [Buffer.from([131])];
    write(value, parts);
    return Buffer.concat(parts);
}

const head = (tag, n) => {
    const b = Buffer.allocUnsafe(5);
    b[0] = tag;
    b.writeUInt32BE(n, 1);
    return b;
};
const atom = s => Buffer.concat([Buffer.from([119, s.length]), Buffer.from(s)]);
const NIL = atom("nil"), TRUE = atom("true"), FALSE = atom("false"), END = Buffer.from([106]);

function big(n) {
    const bytes = [];
    let left = n < 0n ? -n : n;
    for (; left; left >>= 8n) bytes.push(Number(left & 255n));
    return Buffer.from([110, bytes.length, n < 0n ? 1 : 0, ...bytes]);
}

function write(v, out) {
    if (v === null || v === undefined) out.push(NIL);
    else if (v === true) out.push(TRUE);
    else if (v === false) out.push(FALSE);
    else if (typeof v === "string") {
        const b = Buffer.from(v);
        out.push(head(109, b.length), b);
    } else if (typeof v === "bigint") out.push(big(v));
    else if (typeof v === "number") {
        if (Number.isInteger(v)) {
            if (v >= 0 && v < 256) out.push(Buffer.from([97, v]));
            else if (v >= -2147483648 && v < 2147483648) {
                const b = Buffer.allocUnsafe(5);
                b[0] = 98;
                b.writeInt32BE(v, 1);
                out.push(b);
            } else out.push(big(BigInt(v)));
        } else {
            const b = Buffer.allocUnsafe(9);
            b[0] = 70;
            b.writeDoubleBE(v, 1);
            out.push(b);
        }
    } else if (Array.isArray(v)) {
        if (v.length) {
            out.push(head(108, v.length));
            for (const x of v) write(x, out);
        }
        out.push(END);
    } else {
        const entries = Object.entries(v).filter(([, x]) => x !== undefined);
        out.push(head(116, entries.length));
        for (const [k, x] of entries) {
            write(k, out);
            write(x, out);
        }
    }
}

export function decode(buf) {
    let at = 0;
    const u8 = () => buf[at++];
    const u16 = () => (at += 2, buf.readUInt16BE(at - 2));
    const u32 = () => (at += 4, buf.readUInt32BE(at - 4));
    const text = n => buf.toString("utf8", at, at += n);
    const named = s => s === "nil" || s === "null" || s === "undefined" ? null : s === "true" ? true : s === "false" ? false : s;
    const bigint = n => {
        const minus = u8();
        let v = 0n;
        for (let i = n - 1; i >= 0; i--) v = v << 8n | BigInt(buf[at + i]);
        at += n;
        if (minus) v = -v;
        // ids stay exact: as text, the way JSON has them
        return v <= 9007199254740991n && v >= -9007199254740991n ? Number(v) : String(v);
    };
    const list = n => Array.from({ length: n }, term);
    function term() {
        const tag = u8();
        switch (tag) {
        case 70: return at += 8, buf.readDoubleBE(at - 8);
        case 97: return u8();
        case 98: return at += 4, buf.readInt32BE(at - 4);
        case 100: case 118: return named(text(u16()));
        case 115: case 119: return named(text(u8()));
        case 104: return list(u8());
        case 105: return list(u32());
        case 106: return [];
        case 107: { const n = u16(); return Array.from(buf.subarray(at, at += n)); }
        case 108: { const l = list(u32()); if (buf[at] === 106) at++; else term(); return l; }
        case 109: return text(u32());
        case 110: return bigint(u8());
        case 111: return bigint(u32());
        case 116: {
            const o = {};
            for (let n = u32(); n > 0; n--) {
                const k = String(term());
                o[k] = term();
            }
            return o;
        }
        default: throw new Error(`etf: tag ${tag} at ${at - 1}`);
        }
    }
    if (u8() !== 131) throw new Error("etf: not version 131");
    return term();
}
