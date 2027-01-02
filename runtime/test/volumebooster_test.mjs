// Node test: VolumeBooster's synced volumes (plugins/volumeBooster/sync.ts and index.ts). Volumes
// over 200% go to Discord as 200 (settings proto 1, field 16) and come back as what they were when
// the entry still has the modified_at that was sent. Only those floats change: every other byte of
// the proto is kept, and one that doesn't parse goes through as it is.
// Run: node runtime/test/volumebooster_test.mjs (needs npm install in runtime/tools).
import { check, done, ok } from "./harness.mjs";
import { client, key, len, f32, u64, vint, varint, setting, entry, b64, bytesOf, around, U1, U2, ST, T1, T2, T3, SELF, OTHER } from "./volumebooster_env.mjs";

const { Plugin, S, C, logs, flush, ready, update, stored, sync, ...raw } = await client();
// Settings requests not answered yet (while on), so a section can answer them all and start clean.
const pending = { GET: 0, PATCH: 0 };
let on = true;
const patch = (n, proto) => { if (on && n === 1) pending.PATCH++; return raw.patch(n, proto); };
const getReq = n => { if (on && n === 1) pending.GET++; return raw.getReq(n); };
const answer = (method, n, proto) => { if (on && n === 1 && pending[method]) pending[method]--; return raw.answer(method, n, proto); };
const drain = () => { for (const m of ["GET", "PATCH"]) while (pending[m]) answer(m, 1, around()); };
const turn = async v => { on = v; pending.GET = pending.PATCH = 0; await raw.turn(v); };

const volumes = s => S.audioContexts(Uint8Array.from(bytesOf(s))).map(e => `${e.key}=${e.volume}@${e.modifiedAt}`);
// Indexes where two protos differ.
const diff = (a, b) => { const x = bytesOf(a), y = bytesOf(b); return x.length !== y.length ? "length" : x.flatMap((v, i) => v === y[i] ? [] : [i]); };

// ---- the codec
check("base64: strict and canonical only", [S.decodeB64("AAEC") !== null, S.decodeB64("AAE="), S.decodeB64("AAE"), S.decodeB64("A A="), S.decodeB64("AAF="), S.decodeB64(7)].map(v => v === null ? null : v === true ? true : [...v]),
    [true, [0, 1], null, null, null, null]);
for (const n of [0, 1, 2, 3, 4, 50, 51]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff);
    check(`base64 round trip, ${n} bytes`, [S.encodeB64(bytes), [...S.decodeB64(S.encodeB64(bytes))]], [Buffer.from(bytes).toString("base64"), [...bytes]]);
}

const plain = around(entry(1, U1, setting(150, T1, vint(4, 1))), entry(2, ST, setting(200, T1)), entry(1, U2, setting(null, T1)));
check("parses users, streams, a volume left at the default", volumes(plain), [`u:${U1}=150@${T1}`, `s:${ST}=200@${T1}`, `u:${U2}=null@${T1}`]);
check("nothing over 200: sent as it is (the one at 200 listed for the log)", S.capOutgoing(plain), { proto: null, capped: [], at200: [{ key: `s:${ST}`, modifiedAt: String(T1) }], ok: true });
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
check("an entry with no modified_at never gets anything back", S.restoreIncoming(around(entry(1, U1, setting(200, null))), rec).restored, []);
check("an older modified_at (a late echo): neither put back nor stale", (({ proto, restored, stale }) => [proto, restored, stale])(S.restoreIncoming(around(entry(1, U1, setting(200, T1 - 1))), rec)), [null, [], []]);
check("modified_at compared exactly (fixed64 past 2^53)", [S.compareAt("18446744073709551615", "18446744073709551614"), S.compareAt("9007199254740993", "9007199254740992"), S.compareAt("5", "5")], [1, 1, 0]);
// A key given twice (two field 16s): the later entry counts.
const twice = b64([...len(16, entry(1, U1, setting(275, T1))), ...len(16, entry(1, U1, setting(300, T2)))]);
const twiceOut = S.capOutgoing(twice);
check("a key twice: both capped, the later one reported", [volumes(twiceOut.proto), twiceOut.capped], [[`u:${U1}=200@${T1}`, `u:${U1}=200@${T2}`], [{ key: `u:${U1}`, volume: 300, modifiedAt: String(T2) }]]);
const twiceBack = S.restoreIncoming(twiceOut.proto, { [`u:${U1}`]: { volume: 300, modifiedAt: String(T2) } });
check("and back: only the later one put back, not stale", [volumes(twiceBack.proto), twiceBack.restored, twiceBack.stale], [[`u:${U1}=200@${T1}`, `u:${U1}=300@${T2}`], [`u:${U1}`], []]);
check("a key at 200 then 150: only the later one counts (not put back, not logged at 200)",
    [S.restoreIncoming(b64([...len(16, entry(1, U1, setting(200, T2))), ...len(16, entry(1, U1, setting(150, T2)))]), { [`u:${U1}`]: { volume: 300, modifiedAt: String(T2) } }).restored,
        S.capOutgoing(b64([...len(16, entry(1, U1, setting(200, T2))), ...len(16, entry(1, U1, setting(150, T2)))])).at200], [[], []]);
check("a later entry at 200 after an earlier one over: sent as it is, nothing kept", [S.capOutgoing(b64([...len(16, entry(1, U1, setting(275, T1))), ...len(16, entry(1, U1, setting(150, T2)))])).capped], [[]]);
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
    // A varint over 64 bits, a field number over 2^29-1, each before a loud proto
    b64([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02, ...len(16, entry(1, U1, setting(300, T1)))]),
    b64([...vint(536870912, 1), ...len(16, entry(1, U1, setting(300, T1)))]),
    b64([...len(16, entry(1, U1, setting(Infinity, T1)))]), b64([...len(16, entry(1, U1, setting(NaN, T1)))]),
    b64([...len(16, entry(1, U1, [...key(1, 5), 1, 0, 0, 0, ...f32(2, 300), ...u64(3, T1)]))]),   // muted not a varint
    b64([...len(16, entry(1, U1, [...f32(2, 300), ...u64(3, T1), ...key(4, 1), 1, 0, 0, 0, 0, 0, 0, 0]))]),   // soundboard_muted not a varint
];
for (const s of bad) {
    const r = S.capOutgoing(s), g = S.restoreIncoming(s, rec);
    check(`not parsed, left as it is: ${s}`, [r.ok, r.proto, g.ok, g.proto], [false, null, false, null]);
}
// A reference decoder of its own (BigInt varints, written apart from sync.ts) says what is valid,
// and where the volumes are: every fuzzed input must be accepted exactly when it is valid, and a
// valid one must come out with exactly the volumes over 200 (all of them) written as 200.
function reference(bytes) {
    const fieldsOf = (s, e) => {
        const out = [];
        let i = s;
        const vr = () => {
            let v = 0n, sh = 0n;
            for (; ;) {
                if (i >= e) throw new Error("eof");
                const x = bytes[i++];
                v |= BigInt(x & 0x7f) << sh; sh += 7n;
                if (!(x & 0x80)) break;
                if (sh >= 70n) throw new Error("long");
            }
            if (v >= 1n << 64n) throw new Error("over 64 bits");
            return v;
        };
        while (i < e) {
            const k = vr();
            if (k > 0xffffffffn) throw new Error("key");
            const f = k >> 3n, wt = Number(k & 7n);
            if (f < 1n || f > 536870911n) throw new Error("field");
            let st = i;
            if (wt === 0) vr();
            else if (wt === 1) i += 8;
            else if (wt === 5) i += 4;
            else if (wt === 2) { const l = vr(); st = i; if (l > BigInt(e - i)) throw new Error("len"); i += Number(l); }
            else throw new Error("wt");
            if (i > e) throw new Error("end");
            out.push({ f: Number(f), wt, st, en: i });
        }
        return out;
    };
    const want = (c, x) => { if (!c) throw new Error(x); };
    const floats = [];
    for (const t of fieldsOf(0, bytes.length)) {
        if (t.f !== 16) continue;
        want(t.wt === 2, "16");
        for (const m of fieldsOf(t.st, t.en)) {
            if (m.f !== 1 && m.f !== 2) continue;
            want(m.wt === 2, "entry");
            for (const kv of fieldsOf(m.st, m.en)) {
                if (kv.f === 1) want(kv.wt === 1, "key");
                if (kv.f !== 2) continue;
                want(kv.wt === 2, "value");
                for (const x of fieldsOf(kv.st, kv.en)) {
                    if (x.f === 1 || x.f === 4) want(x.wt === 0, "muted");
                    if (x.f === 3) want(x.wt === 1, "modified_at");
                    if (x.f === 2) {
                        want(x.wt === 5, "volume");
                        const v = Buffer.from(bytes.slice(x.st, x.st + 4)).readFloatLE();
                        want(Number.isFinite(v), "finite");
                        floats.push([x.st, v]);
                    }
                }
            }
        }
    }
    return floats;
}
let seed = 7;   // (32-bit LCG: the double-precision one is degenerate)
const rand = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 4294967296 * n); };
// Valid protos of many shapes: users and streams, repeated keys and field 16s, unknown fields
// at every level, volumes around 200.
const randomValid = () => {
    const vols = [null, 0, 100, 199.5, 200, 200.5, 250, 1000];
    const vol = () => { const v = vols[rand(vols.length)]; return v === null ? [] : f32(2, v); };
    const settingBytes = () => [...(rand(2) ? vint(1, rand(2)) : []), ...vol(), ...(rand(4) ? [] : vol()),
        ...(rand(4) ? u64(3, T1 + rand(3)) : []), ...(rand(3) ? [] : vint(4, 1)), ...(rand(3) ? [] : vint(7 + rand(50), rand(300)))];
    // An entry's value sometimes split in two value messages (merged by protobuf).
    const split = (map, id) => [...len(map, [...u64(1, id), ...len(2, settingBytes()), ...len(2, settingBytes())])];
    const chunk = () => Array.from({ length: rand(4) }, () => [...(rand(5) ? entry(1 + rand(2), [U1, U2, ST][rand(3)], settingBytes()) : split(1 + rand(2), [U1, U2, ST][rand(3)])), ...(rand(4) ? [] : vint(5, 3))]).flat();
    const parts = Array.from({ length: 1 + rand(3) }, () => rand(3) ? len(16, chunk()) : rand(2) ? vint(1 + rand(40), rand(1000)) : len(3 + rand(10), [1, 2, 3]));
    return parts.flat();
};
let disagree = 0, wrongBytes = 0, threw = 0, valid = 0, withFloats = 0, withOver = 0, repeated = 0;
for (let i = 0; i < 4000; i++) {
    let bytes;
    const src = rand(2) ? bytesOf(both) : randomValid();
    if (i % 4 === 0) bytes = Array.from({ length: rand(80) }, () => rand(256));
    else if (i % 4 === 1) bytes = src.slice(0, rand(src.length + 1));
    else if (i % 4 === 2) { bytes = src.slice(); for (let k = 0; k <= rand(3); k++) bytes[rand(bytes.length)] = rand(256); }
    else bytes = randomValid();
    const s = b64(bytes);
    let ref = null;
    try { ref = reference(bytes); } catch { }
    let r, g;
    try { r = S.capOutgoing(s); g = S.restoreIncoming(s, rec); } catch (e) { threw++; continue; }
    if (r.ok !== (ref !== null) || g.ok !== r.ok) { disagree++; if (disagree < 3) console.log("disagree:", s, r.ok, ref); continue; }
    if (!ref) { if (r.proto !== null || g.proto !== null) wrongBytes++; continue; }
    valid++;
    if (ref.length) withFloats++;
    if (ref.some(([, v]) => v > 200)) withOver++;
    if (ref.length > 1) repeated++;
    const want = bytes.slice();
    for (const [at, v] of ref) if (v > 200) want.splice(at, 4, 0, 0, 0x48, 0x43);
    const got = r.proto === null ? s : r.proto;
    if (got !== b64(want) || (r.proto === null) !== ref.every(([, v]) => v <= 200)) wrongBytes++;
}
check("fuzzed protos (4000): never throw, accepted exactly when the reference decoder accepts them", [threw, disagree], [0, 0]);
check(`and the valid ones (${valid}) come out with exactly their volumes over 200 at 200`, wrongBytes, 0);
ok("and they mean something (valid, with volumes, over 200, several)", valid > 1000 && withFloats > 600 && withOver > 300 && repeated > 300, JSON.stringify({ valid, withFloats, withOver, repeated }));

// ---- the plugin, through Cinder

ok("plugin named VolumeBooster, keeps its slider setting", Plugin.name === "VolumeBooster" && Plugin.settings.def.multiplier.default === 2);
check("nothing kept yet: READY goes through as it is", ready(SELF, out.proto), out.proto);
const sent = patch(1, both);
check("Phoenix syncs 250% and 400.5%: Discord gets 200 for both", volumes(sent), [`u:${U1}=200@${T1}`, `u:${U2}=150@${T1}`, `s:${ST}=200@${T2}`]);
await flush();
check("kept for this account", stored(), { [SELF]: { [`u:${U1}`]: { volume: 250, modifiedAt: String(T1) }, [`s:${ST}`]: { volume: 400.5, modifiedAt: String(T2) } } });
ok("logged what was sent", logs.some(l => /sent 250% as 200%, 400.5% as 200%, kept here/.test(l)));
patch(1, plain);
ok("and a volume Phoenix sent at 200% itself (it capped a boost, or the user chose 200)", logs.some(l => /sent at 200% as Phoenix had them: 1$/.test(l)));
check("other settings protos (2: frecency) untouched", patch(2, both), both);
check("Discord's answer to the PATCH: our values back", answer("PATCH", 1, sent), both);
check("a GET answer with no request seen (Phoenix's GETs may skip the request hook): left", answer("GET", 1, sent), sent);
getReq(1);
check("one with its request seen: put back", answer("GET", 1, sent), both);
check("answers never change other settings protos", [getReq(2), answer("GET", 2, sent)], ["", sent]);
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
// Turning the plugin off and on during a session, and requests that never get an answer, are in
// volumebooster_restart_test.mjs (they stop answers being changed until Discord restarts).
drain();

// Set 255% then 310%, and a late echo of the first change comes after.
const u2 = (v, at) => around(entry(1, U2, setting(v, at)));
patch(1, u2(255, T1)); patch(1, u2(310, T2)); patch(1, u2(255, T1));   // (the older one sent again too)
await flush();
check("the newer change is the one kept", stored()[SELF][`u:${U2}`], { volume: 310, modifiedAt: String(T2) });
check("a late echo of the older change: left at 200", update(u2(200, T1), true), u2(200, T1));
await flush();
check("and the newer record is not dropped by it", stored()[SELF][`u:${U2}`], { volume: 310, modifiedAt: String(T2) });
check("the newer echo: 310% back", update(u2(200, T2), true), u2(310, T2));

// An answer to this account's PATCH arriving after a switch to another account
// that kept the same id and modified_at.
drain();
patch(1, u2(290, T3));
ready(OTHER, around());
patch(1, u2(330, T3));
await flush();
check("both accounts kept their own", [stored()[SELF][`u:${U2}`].volume, stored()[OTHER][`u:${U2}`].volume], [290, 330]);
// Answers can come in any order: each marked with a second volume (B's 87, A's 61), B's first.
const answerOf = (mark) => around(entry(1, U2, setting(200, T3)), entry(1, U1, setting(mark, T3)));
check("requests of both accounts in flight: B's answer (first) left alone", answer("PATCH", 1, answerOf(87)), answerOf(87));
check("and A's late answer too, not given B's volume", answer("PATCH", 1, answerOf(61)), answerOf(61));
patch(1, u2(330, T3));
check("once that batch is answered, B's next answer is changed again", answer("PATCH", 1, u2(200, T3)), u2(330, T3));
ready(SELF, around(entry(1, U1, setting(200, T1)), entry(1, U2, setting(200, T3))));   // back to this account
drain();

// The old user is still in UserStore between IDENTIFY and READY. These requests
// and updates have no account ID. They cannot read or replace either user's data.
{
    await flush();
    const snapshot = stored();
    getReq(1);
    C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
    check("unconfirmed sign-in leaves an earlier answer alone", answer("GET", 1, u2(200, T3)), u2(200, T3));
    check("unconfirmed gateway echo is not restored", update(u2(200, T3)), u2(200, T3));
    update(around());
    check("the outgoing cap still applies without an account", patch(1, u2(375, T3)), u2(200, T3));
    getReq(1);
    await flush();
    check("full updates and outgoing changes leave saved volumes alone", stored(), snapshot);
    check("READY with its own account still restores",
        ready(SELF, around(entry(1, U1, setting(200, T1)), entry(1, U2, setting(200, T3)))),
        around(entry(1, U1, setting(300, T1)), entry(1, U2, setting(290, T3))));
    check("unconfirmed requests cannot borrow a later login", [answer("GET", 1, u2(200, T3)), answer("PATCH", 1, u2(200, T3))],
        [u2(200, T3), u2(200, T3)]);
    getReq(1);
    check("a confirmed request restores normally", answer("GET", 1, u2(200, T3)), u2(290, T3));
}

// A key's earlier entry over 200 and its later one under: the earlier is still
// capped on the PATCH Phoenix sends (nothing kept); two volume fields in one entry: both capped.
const earlierOver = b64([...len(16, entry(1, U2, setting(275, T1))), ...len(16, entry(1, U2, setting(150, T2)))]);
check("PATCH with 275 then 150 for one key: goes out as 200 then 150", volumes(patch(1, earlierOver)), [`u:${U2}=200@${T1}`, `u:${U2}=150@${T2}`]);
const twoFields = b64(len(16, entry(1, "555555555555555555", [...f32(2, 280), ...f32(2, 300), ...u64(3, T3)])));
const twoOut = bytesOf(patch(1, twoFields));
check("two volume fields in one entry: both go out as 200, 300 kept", [twoOut.join().split("0,0,72,67").length - 1, (await flush(), stored()[SELF]["u:555555555555555555"])], [2, { volume: 300, modifiedAt: String(T3) }]);
answer("PATCH", 1, earlierOver); answer("PATCH", 1, twoFields);   // (their answers)

// An entry's value split in two value messages is one value (protobuf merges them).
const splitValue = (...values) => b64(len(16, len(1, [...u64(1, "666666666666666666"), ...values.flatMap(v => len(2, v))])));
const sv = bytesOf(patch(1, splitValue(f32(2, 280), u64(3, T3))));
check("value split in two (volume, then modified_at): capped, and kept with its modified_at", [sv.join().split("0,0,72,67").length - 1, (await flush(), stored()[SELF]["u:666666666666666666"])], [1, { volume: 280, modifiedAt: String(T3) }]);
const sv2 = bytesOf(patch(1, splitValue([...f32(2, 280), ...u64(3, T3)], f32(2, 300))));
check("two value messages with 280 then 300: both capped, 300 kept", [sv2.join().split("0,0,72,67").length - 1, (await flush(), stored()[SELF]["u:666666666666666666"])], [2, { volume: 300, modifiedAt: String(T3) }]);
answer("PATCH", 1, b64(sv)); answer("PATCH", 1, b64(sv2));

// Without a modified_at a capped volume is sent as 200 but not kept (it could never be matched).
patch(1, around(entry(1, "444444444444444444", setting(300, null))));
await flush();
ok("no modified_at: not kept", !("u:444444444444444444" in stored()[SELF]) && logs.some(l => /sent 300% as 200% \(no modified_at: not kept\)/.test(l)));

// A proto that doesn't parse: sent as it is, one warning.
const before = logs.length;
check("garbage proto: sent as it is", [patch(1, "AAE"), patch(1, b64([0x82]))], ["AAE", b64([0x82])]);
check("warned once", logs.slice(before).filter(l => /did not parse/.test(l)).length, 1);
check("a body with no settings string: untouched", C.http("req:PATCH /users/@me/settings-proto/:id", "/users/@me/settings-proto/1", "0", JSON.stringify({ settings: 5 })), "");

// Off: nothing is touched.
await turn(false);
check("plugin off: requests untouched (the core limits them, volume_limit_test.cpp)", patch(1, both), both);
check("plugin off: READY untouched", ready(SELF, sent), sent);

check("plugin off: nothing is kept any longer", stored(), {});

// Off then on again before the DataStore read finishes: one READY watcher, records loaded once.
sync(true); sync(false); await turn(true);
check("on, off, on: what was kept before doesn't come back", ready(SELF, around(entry(1, U1, setting(200, T1)))), around(entry(1, U1, setting(200, T1))));
ready(SELF, around());
patch(1, around(entry(1, U1, setting(300, T1))));
await flush();
check("and works again", ready(SELF, around(entry(1, U1, setting(200, T1)))), around(entry(1, U1, setting(300, T1))));
await turn(false);
sync(true); await turn(false);
check("off with a start() still waiting: nothing restored after", ready(SELF, around(entry(1, U1, setting(200, T1)))), around(entry(1, U1, setting(200, T1))));

done();
