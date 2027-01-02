// Shared by the VolumeBooster tests: a protobuf writer of its own (not sync.ts's reader), and a
// Cinder with the plugin in it ("a client": each call boots a new one, as a Discord restart).
import { bootCinder, bundle } from "./harness.mjs";

export const varint = n => { const o = []; n = BigInt(n); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; o.push(b); } while (n); return o; };
export const key = (f, wt) => varint(f * 8 + wt);
export const len = (f, bytes) => [...key(f, 2), ...varint(bytes.length), ...bytes];
export const f32 = (f, v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return [...key(f, 5), ...b]; };
export const u64 = (f, v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return [...key(f, 1), ...b]; };
export const vint = (f, v) => [...key(f, 0), ...varint(v)];
// AudioContextSetting { muted 1, volume 2, modified_at 3, soundboard_muted 4 }; volume null: none.
export const setting = (volume, at, extra = []) => [...vint(1, 0), ...(volume === null ? [] : f32(2, volume)), ...(at === null ? [] : u64(3, at)), ...extra];
export const entry = (map, id, s) => len(map, [...u64(1, id), ...len(2, s)]);   // map 1: user, 2: stream
export const b64 = bytes => Buffer.from(bytes).toString("base64");
export const bytesOf = s => [...Buffer.from(s, "base64")];

export const U1 = "111111111111111111", U2 = "222222222222222222", ST = "333333333333333333";
export const T1 = 1734700000000, T2 = 1734700099999, T3 = T2 + 5000;
export const SELF = "999999999999999999", OTHER = "888888888888888888";
// Other settings around field 16, as Phoenix sends them: versions (1), a packed list, status (11),
// an unknown varint field, a second field 16 (protobuf merges repeated messages).
export const around = (...audio) => b64([
    ...len(1, [...vint(1, 5), ...vint(2, 1)]),
    ...len(3, [...varint(300), ...varint(1), ...varint(70000)]),
    ...len(11, len(1, len(1, [...Buffer.from("dnd")]))),
    ...audio.flatMap(a => len(16, a)),
    ...vint(999, 12345),
]);

// kept: what an earlier run left in the DataStore. settled: false gives the client as it is right after the last plugin's start.
export async function client(kept, settled = true) {
    let enabled = true, data = JSON.stringify(kept ? { VencordStore: { VolumeBooster_syncedVolumes: kept } } : {}), now = 1000, sets = [];
    const logs = [];
    const C = bootCinder({
        now: () => now, pluginEnabled: () => enabled,
        log: (level, msg) => logs.push(`${level} ${msg}`),
        dataLoad: () => data, dataSave: v => { data = v; },
        nativeHelpers: plugin => plugin === "VolumeBooster" ? '["sets"]' : "[]", nativeCall: () => { const s = JSON.stringify(sets); sets = []; return s; },
    });
    const [{ default: Plugin }, S] = await bundle(["plugins/volumeBooster/index.ts", "plugins/volumeBooster/sync.ts"]);
    C.sync();
    // Promises settle, then time passes.
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick(); };
    if (settled) await flush();
    else for (let i = 0; i < 10; i++) await null;   // (the core runs the waiting promises after each plugin's start)
    const c = {
        C, Plugin, S, logs, flush,
        // What was set with the menu's sliders: [id, stream, volume, ms ago], newest first (native.cpp; each is
        // answered once).
        sets(...d) { sets = d; },
        menu: id => C.navMenu("user-context", id, ""),
        // Turned on or off (in settings), then let it settle.
        async turn(on) { enabled = on; C.sync(); await flush(); },
        sync(on) { enabled = on; C.sync(); },
        ready(user, proto) {
            const frame = JSON.stringify({ op: 0, t: "READY", d: { user: { id: user }, user_settings_proto: proto, guilds: [] } });
            const r = C.intercept("READY", frame);
            const outFrame = r && r !== "DROP" ? r : frame;
            C.flux("READY", outFrame);
            return JSON.parse(outFrame).d.user_settings_proto;
        },
        // What Discord signs in with (IDENTIFY), after the plugins.
        identify(d) {
            if (!enabled) return d;
            const r = C.intercept("send:2", JSON.stringify({ op: 2, d }));
            return r ? JSON.parse(r).d : d;
        },
        update(proto, partial = false, type = 1) {
            const frame = JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE", d: { settings: { type, proto }, partial } });
            const r = C.intercept("USER_SETTINGS_PROTO_UPDATE", frame);
            return (r ? JSON.parse(r) : JSON.parse(frame)).d.settings.proto;
        },
        // As the core does (core/js.cpp wanted_locked): JavaScript is only asked while the plugin's switch is on or a
        // handler was added at run time. Its own last step (core/volume_limit.h) is not in here.
        patch(n, proto) {
            const key = "req:PATCH /users/@me/settings-proto/:id";
            if (!enabled && !C.httpInterceptors.get(key)?.size) return proto;
            const r = C.http(key, `/users/@me/settings-proto/${n}`, "0", JSON.stringify({ settings: proto }));
            return r ? JSON.parse(r).settings : proto;
        },
        getReq: n => C.http("req:GET /users/@me/settings-proto/:id", `/users/@me/settings-proto/${n}`, "0", ""),
        answer(method, n, proto) {
            const r = C.http(`res:${method} /users/@me/settings-proto/:id`, `/users/@me/settings-proto/${n}`, "200", JSON.stringify({ settings: proto }));
            return r ? JSON.parse(r).settings : proto;
        },
        // The DataStore file: idb-keyval's default store, then the key.
        stored: () => Object.values(JSON.parse(data)).find(b => b && "VolumeBooster_syncedVolumes" in b)?.VolumeBooster_syncedVolumes ?? null,
    };
    return c;
}
