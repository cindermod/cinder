// The few lines of protobuf the synced settings need. A message is a list of [field, wire type, value];
// a change from the client replaces the top-level groups it names, as Discord's server does.
const varint = n => {
    const out = [];
    for (n = BigInt.asUintN(64, BigInt(n)); n > 127n; n >>= 7n) out.push(Number(n & 127n) | 128);
    out.push(Number(n));
    return Buffer.from(out);
};

/** [[field, value]]: a number or boolean is a varint, a string text, an array another message, a Buffer raw bytes. */
export function message(fields) {
    return Buffer.concat(fields.flatMap(([field, v]) => {
        if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return [varint(field << 3), varint(typeof v === "boolean" ? +v : v)];
        const body = Array.isArray(v) ? message(v) : Buffer.from(v);
        return [varint(field << 3 | 2), varint(body.length), body];
    }));
}

/** The top-level fields of a message: [[field, its bytes with the tag]]. */
export function fields(buf) {
    const out = [];
    let at = 0;
    const read = () => {
        let v = 0n, shift = 0n, b;
        do {
            if (at >= buf.length) throw new Error("protobuf: cut off");
            b = buf[at++];
            v |= BigInt(b & 127) << shift;
            shift += 7n;
        } while (b & 128);
        return Number(v);
    };
    while (at < buf.length) {
        const start = at, tag = read(), wire = tag & 7;
        if (wire === 0) read();
        else if (wire === 1) at += 8;
        else if (wire === 2) {
            const n = read();   // (first: `at += read()` would add to where it was before the length)
            at += n;
        } else if (wire === 5) at += 4;
        else throw new Error(`protobuf: wire type ${wire}`);
        if (at > buf.length) throw new Error("protobuf: cut off");
        out.push([tag >> 3, buf.subarray(start, at)]);
    }
    return out;
}

export function merge(old, change) {
    const changed = fields(change), named = new Set(changed.map(([f]) => f));
    return Buffer.concat([...fields(old).filter(([f]) => !named.has(f)), ...changed].map(([, b]) => b));
}
