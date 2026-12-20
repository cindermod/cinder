// Node test: VolumeBooster's synced volumes (plugins/volumeBooster/sync.ts and index.ts). Volumes
// over 200% go to Discord as 200 (settings proto 1, field 16) and come back as what they were when
// the entry still has the modified_at that was sent. Only those floats change: every other byte of
// the proto is kept, and one that doesn't parse goes through as it is.
// Run: node runtime/test/volumebooster_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let enabled = true, data = "{}", now = 1000;
const logs = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled,
    log: (level, msg) => logs.push(`${level} ${msg}`),
    dataLoad: () => data, dataSave: v => { data = v; },
});
const [{ default: Plugin }, S] = await bundle(["plugins/volumeBooster/index.ts", "plugins/volumeBooster/sync.ts"]);
C.sync();
// Promises settle, then time passes (the DataStore saves 250 ms after a change).
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick(); };
await flush();

// A protobuf writer of its own (not sync.ts's reader).
const varint = n => { const o = []; n = BigInt(n); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const key = (f, wt) => varint(f * 8 + wt);
const len = (f, bytes) => [...key(f, 2), ...varint(bytes.length), ...bytes];
const f32 = (f, v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return [...key(f, 5), ...b]; };
const u64 = (f, v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return [...key(f, 1), ...b]; };
const vint = (f, v) => [...key(f, 0), ...varint(v)];
// AudioContextSetting { muted 1, volume 2, modified_at 3, soundboard_muted 4 }; volume null: none.
const setting = (volume, at, extra = []) => [...vint(1, 0), ...(volume === null ? [] : f32(2, volume)), ...(at === null ? [] : u64(3, at)), ...extra];
const entry = (map, id, s) => len(map, [...u64(1, id), ...len(2, s)]);   // map 1: user, 2: stream
const b64 = bytes => Buffer.from(bytes).toString("base64");
const bytesOf = s => [...Buffer.from(s, "base64")];
const volumes = s => S.audioContexts(Uint8Array.from(bytesOf(s))).map(e => `${e.key}=${e.volume}@${e.modifiedAt}`);
// Indexes where two protos differ.
const diff = (a, b) => { const x = bytesOf(a), y = bytesOf(b); return x.length !== y.length ? "length" : x.flatMap((v, i) => v === y[i] ? [] : [i]); };

const U1 = "111111111111111111", U2 = "222222222222222222", ST = "333333333333333333";
const T1 = 1734700000000, T2 = 1734700099999;
// Other settings around field 16, as Phoenix sends them: versions (1), a packed list, status (11),
// an unknown varint field, a second field 16 (protobuf merges repeated messages).
const around = (...audio) => b64([
    ...len(1, [...vint(1, 5), ...vint(2, 1)]),
    ...len(3, [...varint(300), ...varint(1), ...varint(70000)]),
    ...len(11, len(1, len(1, [...Buffer.from("dnd")]))),
    ...audio.flatMap(a => len(16, a)),
    ...vint(999, 12345),
]);

// ---- the codec
check("base64: strict and canonical only", [S.decodeB64("AAEC") !== null, S.decodeB64("AAE="), S.decodeB64("AAE"), S.decodeB64("A A="), S.decodeB64("AAF="), S.decodeB64(7)].map(v => v === null ? null : v === true ? true : [...v]),
    [true, [0, 1], null, null, null, null]);
for (const n of [0, 1, 2, 3, 4, 50, 51]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff);
    check(`base64 round trip, ${n} bytes`, [S.encodeB64(bytes), [...S.decodeB64(S.encodeB64(bytes))]], [Buffer.from(bytes).toString("base64"), [...bytes]]);
}

const plain = around(entry(1, U1, setting(150, T1, vint(4, 1))), entry(2, ST, setting(200, T1)), entry(1, U2, setting(null, T1)));
check("parses users, streams, a volume left at the default", volumes(plain), [`u:${U1}=150@${T1}`, `s:${ST}=200@${T1}`, `u:${U2}=null@${T1}`]);
check("nothing over 200: sent as it is (the one at 200 listed for the log)", S.capOutgoing(plain), { proto: null, capped: [], at200: [`s:${ST}`], ok: true });
check("only field 16 is read (the same shape in another field: left)", S.capOutgoing(b64([...len(15, entry(1, U1, setting(300, T1)))])), { proto: null, capped: [], at200: [], ok: true });
check("no field 16 at all: the same", S.capOutgoing(b64([...vint(999, 1), ...len(1, [1, 2, 3])])), { proto: null, capped: [], at200: [], ok: true });
check("an empty proto (no settings yet): the same", S.capOutgoing(""), { proto: null, capped: [], at200: [], ok: true });

const loud2 = around(entry(1, U1, setting(250, T1)), entry(1, U2, setting(150, T1)));
const both = b64([...bytesOf(loud2), ...len(16, entry(2, ST, setting(400.5, T2)))]);
const out = S.capOutgoing(both);
check("over 200: sent as 200, the real values reported", [out.ok, out.capped, volumes(out.proto)],
    [true, [{ key: `u:${U1}`, volume: 250, modifiedAt: String(T1) }, { key: `s:${ST}`, volume: 400.5, modifiedAt: String(T2) }],
        [`u:${U1}=200@${T1}`, `u:${U2}=150@${T1}`, `s:${ST}=200@${T2}`]]);
const changed = diff(both, out.proto);
ok("only the two floats' bytes changed (same length, nothing else moved)", Array.isArray(changed) && changed.length > 0 && changed.length <= 8
    && changed.every(i => { const b = bytesOf(out.proto); return [0, 1, 2, 3].some(k => b.slice(i - k, i - k + 4).join() === "0,0,72,67"); }), JSON.stringify(changed));
check("capping a capped proto changes nothing", S.capOutgoing(out.proto).proto, null);
ok("a volume with no modified_at is still capped (reported without one)", S.capOutgoing(around(entry(1, U1, setting(300, null)))).capped[0]?.modifiedAt === null);

// What comes back.
const rec = { [`u:${U1}`]: { volume: 250, modifiedAt: String(T1) }, [`s:${ST}`]: { volume: 400.5, modifiedAt: String(T2) } };
const back = S.restoreIncoming(out.proto, rec);
check("synced 200 with the same modified_at: put back", [back.restored, back.stale, volumes(back.proto)],
    [[`u:${U1}`, `s:${ST}`], [], [`u:${U1}=250@${T1}`, `u:${U2}=150@${T1}`, `s:${ST}=400.5@${T2}`]]);
check("and byte for byte what Phoenix sent first", back.proto, both);
const elsewhere = S.restoreIncoming(around(entry(1, U1, setting(80, T2)), entry(2, ST, setting(200, T2))), rec);
check("changed on another device (other modified_at): theirs wins, the record is stale; the stream's still put back",
    [volumes(elsewhere.proto), elsewhere.restored, elsewhere.stale], [[`u:${U1}=80@${T2}`, `s:${ST}=400.5@${T2}`], [`s:${ST}`], [`u:${U1}`]]);
const notSeen = S.restoreIncoming(around(entry(1, U2, setting(200, T1))), rec);
check("ids not in it: reported as unseen (seen lists what is)", [notSeen.proto, [...notSeen.seen]], [null, [`u:${U2}`]]);
check("same modified_at but not 200 (not ours to change): left", S.restoreIncoming(around(entry(1, U1, setting(180, T1))), rec).proto, null);
check("a record with no modified_at never puts anything back", S.restoreIncoming(around(entry(1, U1, setting(200, null))), { [`u:${U1}`]: { volume: 300, modifiedAt: null } }).restored, []);
check("records named like Object.prototype keys are not looked up there", S.restoreIncoming(around(entry(1, U1, setting(200, T1))), Object.create({ [`u:${U1}`]: { volume: 300, modifiedAt: String(T1) } })).restored, []);

// Anything that doesn't parse goes through untouched: garbage, truncations, flipped bytes.
const bad = [
    "not base64!", "AAE", b64([0x82]), b64([0x82, 0x01, 0x05, 0x01]), b64([0x0b, 0x00]),
    b64([...len(16, [...key(1, 0), 1])]),                                 // a map entry not a message
    b64([...len(16, len(1, [...vint(1, 1), ...len(2, setting(150, T1))]))]),   // a map key not fixed64
    // Each of these would parse if its own check were missing: the 8 bytes 0x28, 1, 0x28, 1, 0x28, 1, 0x28, 1 read as a message too.
    b64([...key(16, 1), 0x28, 1, 0x28, 1, 0x28, 1, 0x28, 1]),                                            // field 16 not a message
    b64([...len(16, [...key(1, 1), 0x28, 1, 0x28, 1, 0x28, 1, 0x28, 1])]),                               // a map entry not a message
    b64([...len(16, len(1, [...u64(1, 5), ...key(2, 1), 0x28, 1, 0x28, 1, 0x28, 1, 0x28, 1]))]),         // a map value not a message
    b64([...key(16, 2), 2, 0x0a, 11, ...u64(1, 5), ...vint(3, 1)]),        // a map entry longer than field 16 (fits the proto)
    b64([...len(16, entry(1, U1, [...f32(2, 300), ...vint(3, 5), ...vint(4, 1), ...vint(4, 1), ...vint(4, 1), ...vint(4, 1)])), ...vint(999, 1)]),   // modified_at not fixed64
    b64([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00, ...len(16, entry(1, U1, setting(300, T1)))]),   // an 11-byte varint
    b64([0x00, 0x00, ...len(16, entry(1, U1, setting(300, T1)))]),   // field 0
    b64([...len(16, entry(1, U1, [...key(2, 1), 0, 0, 0, 0, 0, 0, 0x69, 0x40]))]),   // volume as a double
];
for (const s of bad) {
    const r = S.capOutgoing(s), g = S.restoreIncoming(s, rec);
    check(`not parsed, left as it is: ${s}`, [r.ok, r.proto, g.ok, g.proto], [false, null, false, null]);
}
let seed = 7;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
let fuzzBad = 0;
for (let i = 0; i < 3000; i++) {
    const src = bytesOf(both);
    let bytes;
    if (i % 3 === 0) bytes = Array.from({ length: rand(80) }, () => rand(256));
    else if (i % 3 === 1) bytes = src.slice(0, rand(src.length));
    else { bytes = src.slice(); for (let k = 0; k <= rand(3); k++) bytes[rand(bytes.length)] = rand(256); }
    const s = b64(bytes);
    let r, g;
    try { r = S.capOutgoing(s); g = S.restoreIncoming(s, rec); } catch (e) { fuzzBad++; if (fuzzBad < 3) console.log("threw:", s, e); continue; }
    if (!r.ok && (r.proto !== null || g.proto !== null || g.ok)) fuzzBad++;
    if (r.proto !== null) {
        const d = diff(s, r.proto), o = bytesOf(r.proto);
        if (!Array.isArray(d) || !d.every(i => [0, 1, 2, 3].some(k => o.slice(i - k, i - k + 4).join() === "0,0,72,67"))) fuzzBad++;
    }
}
check("fuzzed protos (3000): never throw; when parsed, only capped floats change", fuzzBad, 0);

// ---- the plugin, through Cinder
const SELF = "999999999999999999", OTHER = "888888888888888888";
const ready = (user, proto) => {
    const frame = JSON.stringify({ op: 0, t: "READY", d: { user: { id: user }, user_settings_proto: proto, guilds: [] } });
    const r = C.intercept("READY", frame);
    const outFrame = r && r !== "DROP" ? r : frame;
    C.flux("READY", outFrame);
    return JSON.parse(outFrame).d.user_settings_proto;
};
const update = (proto, partial = false, type = 1) => {
    const frame = JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE", d: { settings: { type, proto }, partial } });
    const r = C.intercept("USER_SETTINGS_PROTO_UPDATE", frame);
    return (r ? JSON.parse(r) : JSON.parse(frame)).d.settings.proto;
};
const patch = (n, proto) => {
    const r = C.http("req:PATCH /users/@me/settings-proto/:id", `/users/@me/settings-proto/${n}`, "0", JSON.stringify({ settings: proto }));
    return r ? JSON.parse(r).settings : proto;
};
const answer = (method, n, proto) => {
    const r = C.http(`res:${method} /users/@me/settings-proto/:id`, `/users/@me/settings-proto/${n}`, "200", JSON.stringify({ settings: proto }));
    return r ? JSON.parse(r).settings : proto;
};
// The DataStore file: idb-keyval's default store, then the key.
const stored = () => Object.values(JSON.parse(data)).find(b => b && "VolumeBooster_syncedVolumes" in b)?.VolumeBooster_syncedVolumes ?? null;

ok("plugin named VolumeBooster, keeps its slider setting", Plugin.name === "VolumeBooster" && Plugin.settings.def.multiplier.default === 2);
check("nothing kept yet: READY goes through as it is", ready(SELF, out.proto), out.proto);
const sent = patch(1, both);
check("Phoenix syncs 250% and 400.5%: Discord gets 200 for both", volumes(sent), [`u:${U1}=200@${T1}`, `u:${U2}=150@${T1}`, `s:${ST}=200@${T2}`]);
await flush();
check("kept for this account", stored(), { [SELF]: { [`u:${U1}`]: { volume: 250, modifiedAt: String(T1) }, [`s:${ST}`]: { volume: 400.5, modifiedAt: String(T2) } } });
ok("logged what was sent", logs.some(l => /sent u:111111111111111111 250% as 200%, s:333333333333333333 400.5% as 200%, kept here/.test(l)));
patch(1, plain);
ok("and a volume Phoenix sent at 200% itself (it capped a boost, or the user chose 200)", logs.some(l => /sent at 200% as Phoenix had them: s:333333333333333333/.test(l)));
check("other settings protos (2: frecency) untouched", patch(2, both), both);
check("Discord's answer to the PATCH: our values back", answer("PATCH", 1, sent), both);
check("a later GET: the same", answer("GET", 1, sent), both);
check("a REST answer with another modified_at (maybe another account's, after a switch) drops nothing",
    [answer("GET", 1, around(entry(1, U1, setting(200, T2)))), (await flush(), Object.keys(stored()[SELF]))],
    [around(entry(1, U1, setting(200, T2))), [`u:${U1}`, `s:${ST}`]]);
check("restart: READY's proto gets them back before Phoenix reads it", ready(SELF, sent), both);
check("type 2 settings updates (frecency) are not looked at", update(sent, false, 2), sent);
check("a partial update without the stream (nothing about it): nothing dropped",
    [update(around(entry(1, U2, setting(120, T2))), true), (await flush(), Object.keys(stored()[SELF]))], [around(entry(1, U2, setting(120, T2))), [`u:${U1}`, `s:${ST}`]]);
check("another account's READY with the same entries: left (records are per account)", ready(OTHER, sent), sent);
ready(SELF, sent);   // back to this account

// Changed on another device: a partial update with a newer modified_at drops only that record.
const fromPhone = around(entry(1, U1, setting(90, T2)), entry(2, ST, setting(200, T2)));
check("another device sets 90%: left as theirs", update(fromPhone, true), b64([...bytesOf(around(entry(1, U1, setting(90, T2)), entry(2, ST, setting(400.5, T2))))]));
await flush();
check("its record dropped, the stream's kept", Object.keys(stored()[SELF]), [`s:${ST}`]);
const full = update(around(entry(1, U1, setting(90, T2))));
await flush();
check("a full update without the stream: its record dropped too", [full, stored()[SELF]], [around(entry(1, U1, setting(90, T2))), {}]);

// Records of another account are not dropped by this one's settings.
patch(1, around(entry(1, U1, setting(300, T1))));
await flush();
ready(OTHER, around());
await flush();
check("another account signing in leaves this one's records", Object.keys(stored()[SELF] ?? {}), [`u:${U1}`]);
ready(SELF, around(entry(1, U1, setting(200, T1))));

// A proto that doesn't parse: sent as it is, one warning.
const before = logs.length;
check("garbage proto: sent as it is", [patch(1, "AAE"), patch(1, b64([0x82]))], ["AAE", b64([0x82])]);
check("warned once", logs.slice(before).filter(l => /did not parse/.test(l)).length, 1);
check("a body with no settings string: untouched", C.http("req:PATCH /users/@me/settings-proto/:id", "/users/@me/settings-proto/1", "0", JSON.stringify({ settings: 5 })), "");

// Off: nothing is touched.
enabled = false; C.sync(); await flush();
check("plugin off: 250% goes out as 250%", patch(1, both), both);
check("plugin off: READY untouched", ready(SELF, sent), sent);

// Off then on again before the DataStore read finishes: one READY watcher, records loaded once.
enabled = true; C.sync(); enabled = false; C.sync(); enabled = true; C.sync(); await flush();
check("on, off, on: works again, kept records come back", ready(SELF, around(entry(1, U1, setting(200, T1)))), around(entry(1, U1, setting(300, T1))));
enabled = false; C.sync(); await flush();
enabled = true; C.sync(); enabled = false; C.sync(); await flush();
check("off with a start() still waiting: nothing restored after", ready(SELF, around(entry(1, U1, setting(200, T1)))), around(entry(1, U1, setting(200, T1))));

done();
