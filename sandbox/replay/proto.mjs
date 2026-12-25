// Just enough protobuf for the account's synced settings (settings-proto/1), which hold the server
// folders, the theme and which hints were seen. A message is a list of [field number, wire type, value].

function varint(n) {
    n = BigInt.asUintN(64, BigInt(n));
    const out = [];
    do { out.push(Number(n & 127n) | (n > 127n ? 128 : 0)); n >>= 7n; } while (n);
    return Buffer.from(out);
}
const fixed64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

const field = (no, type, data) => Buffer.concat([varint(no << 3 | type), data]);
export const int = (no, n) => field(no, 0, varint(n));
export const bytes = (no, data) => field(no, 2, Buffer.concat([varint(data.length), data]));
export const text = (no, s) => bytes(no, Buffer.from(s));
export const message = (no, ...parts) => bytes(no, Buffer.concat(parts));
export const ids = (no, list) => bytes(no, Buffer.concat(list.map(fixed64)));   // packed fixed64
// google.protobuf's boxed values: a message whose field 1 is the value
export const boxed = { bool: (no, on) => message(no, ...(on ? [int(1, 1)] : [])), int: (no, n) => message(no, int(1, n)), text: (no, s) => message(no, text(1, s)) };

// [[field number, the bytes of the whole field], ...]
export function split(data) {
    const out = [];
    let at = 0;
    const read = () => { let n = 0n, shift = 0n, b; do { b = data[at++]; if (b === undefined) throw new Error("cut off"); n |= BigInt(b & 127) << shift; shift += 7n; } while (b & 128); return n; };
    while (at < data.length) {
        const from = at, key = read(), type = Number(key & 7n);
        if (type === 0) read();
        else if (type === 1) at += 8;
        else if (type === 2) { const n = Number(read()); at += n; }
        else if (type === 5) at += 4;
        else throw new Error(`wire type ${type}`);
        if (at > data.length) throw new Error("cut off");
        out.push([Number(key >> 3n), data.subarray(from, at)]);
    }
    return out;
}

// What Discord does with a change: each section of the settings that is in it replaces the old one.
export function merge(old, change) {
    const fresh = split(change), numbers = new Set(fresh.map(([no]) => no));
    return Buffer.concat([...split(old).filter(([no]) => !numbers.has(no)), ...fresh].sort((a, b) => a[0] - b[0]).map(([, b]) => b));
}

// PreloadedUserSettings of the made-up account. folders: [{ id, name, color, guilds: [id] }]; a folder
// without an id is a server on its own.
export function makeSettings({ folders, theme = "dark", developer = true }) {
    return Buffer.concat([
        message(1, int(1, 1), int(3, 1)),                                   // versions
        message(4, bytes(1, Buffer.alloc(200, 255))),                       // user_content: every hint and tour was seen
        message(11, boxed.text(1, "online"), boxed.bool(3, true)),          // status, show the current game
        message(12, boxed.text(1, "en-US")),                                // localization
        message(13, int(1, theme === "light" ? 2 : 1), ...(developer ? [int(2, 1)] : [])),   // appearance: theme, developer mode
        message(14, ...folders.map(f => message(1, ids(1, f.guilds), ...(f.id ? [boxed.int(2, f.id), boxed.text(3, f.name), boxed.int(4, f.color)] : []))),
            ids(2, folders.flatMap(f => f.guilds))),                        // guild_folders
    ]);
}
