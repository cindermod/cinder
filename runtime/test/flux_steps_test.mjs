// Node test: a big gateway event handed to cinder.js in slices (core/flux_slices.h): fluxBegin, the
// frame's pieces (fluxPiece), then fluxStep until it returns "". The stores and the flux handlers
// must end up exactly as when the frame comes whole (__cinder.flux), with the work spread over many
// fluxStep calls of a few ms, the stores filling step by step. Run: node test/flux_steps_test.mjs
// (needs tools/npm install).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 0;
const logs = [];
const impl = { now: () => clock++, pluginEnabled: () => true, log: (lvl, text) => logs.push(text) };

// The pieces core/flux_slices.h makes, cut here from the value: an object or array whose JSON is
// bigger than `slice` is opened; runs of smaller members / elements are cut once they reach it.
// [op, key, text]: 0 members, 1 elements, 2 / 3 an object / array opens (key: JSON string or ""), 4 closes.
function cut(value, slice) {
    const out = [];
    const emit = (v, key) => {
        const arr = Array.isArray(v);
        out.push([arr ? "3" : "2", key === undefined ? "" : JSON.stringify(key), ""]);
        let run = [], size = 0;
        const flush = () => {
            if (run.length) out.push(arr ? ["1", "", `[${run.join(",")}]`] : ["0", "", `{${run.join(",")}}`]);
            run = []; size = 0;
        };
        for (const [k, child] of arr ? v.map((c, i) => [i, c]) : Object.entries(v)) {
            const t = JSON.stringify(child);
            if (child && typeof child === "object" && t.length > slice) { flush(); emit(child, arr ? undefined : k); continue; }
            run.push(arr ? t : `${JSON.stringify(k)}:${t}`);
            if ((size += t.length) >= slice) flush();
        }
        flush();
        out.push(["4", "", ""]);
    };
    emit(value);
    return out;
}

function sliced(C, type, pieces) {
    C.fluxBegin(type);
    for (const [op, key, text] of pieces) C.fluxPiece(op, key, text);
    let calls = 0;
    const seen = [];
    while (C.fluxStep() === "more") { calls++; seen.push(storesNow()); }
    return { calls: calls + 1, seen };
}

// A READY like Discord's, top-level keys in a shuffled order (the stores must not depend on it).
const guilds = [], users = [], merged = [], reads = [];
for (let g = 0; g < 30; g++) {
    const channels = [];
    for (let k = 0; k < 40; k++) channels.push({ id: `${g}0${k}`, type: 0, name: `c${k}`, last_message_id: `9${g}${k}` });
    guilds.push({ id: `g${g}`, properties: { name: `guild ${g}`, owner_id: "u1" }, channels, roles: [{ id: "r1", color: 255, position: 1 }], member_count: 10 });
    merged.push([{ user_id: `u${g}`, roles: ["r1"], nick: g % 2 ? `nick${g}` : null }]);
}
for (let i = 0; i < 1500; i++) users.push({ id: `u${i}`, username: `user${i}`, discriminator: "0", global_name: i % 3 ? null : `User ${i}` });
for (let i = 0; i < 400; i++) reads.push({ id: `${i % 30}0${i % 40}`, last_message_id: `8${i}` });
const d = {
    read_state: { entries: reads, partial: false }, guilds, session_id: "s1", users, merged_members: merged,
    relationships: [{ id: "u5", type: 1, user: { id: "u5", username: "user5" }, nickname: "five" }, { id: "u6", type: 2 }],
    user: { id: "u1", username: "me" }, private_channels: [{ id: "dm1", type: 1, recipient_ids: ["u5"] }], sessions: [],
};
const frame = { t: "READY", s: 1, op: 0, d };
const text = JSON.stringify(frame);

let stores = null;
const storesNow = () => stores && { users: Object.keys(stores.UserStore.getUsers()).length, guilds: stores.GuildStore.getGuildCount() };
const digest = s => JSON.stringify({
    me: s.UserStore.getCurrentUser(), users: s.UserStore.getUsers(), guilds: s.GuildStore.getGuilds(),
    channels: guilds.map(g => s.ChannelStore.getMutableGuildChannelsForGuild(g.id)), dm: s.ChannelStore.getChannel("dm1"),
    members: guilds.map(g => s.GuildMemberStore.getMembers(g.id)), rel: s.RelationshipStore.getRelationships(),
    nick: s.RelationshipStore.getNickname("u5"), reads: reads.map(r => s.ReadStateStore.ackMessageId(r.id)),
});

async function boot() {
    // (a broken piece below is reported, as a broken frame is)
    const C = bootCinder(impl, { allowErrors: /flux READY: bad frame/ });
    stores = await bundle("cinder/stores");
    const got = [];
    C.fluxListeners.set("READY", new Set([a => got.push(["READY", a.guilds.length, a.users.length, a.sessionId])]));
    C.fluxListeners.set("CONNECTION_OPEN", new Set([() => got.push(["CONNECTION_OPEN"])]));
    return { C, got };
}

// Whole, as before.
let { C, got } = await boot();
C.flux("READY", text);
const whole = digest(stores), wholeGot = got;
check("whole: the handlers got READY, then CONNECTION_OPEN", wholeGot, [["READY", 30, 1500, "s1"], ["CONNECTION_OPEN"]]);

// In slices of 2 KB, on fresh stores.
({ C, got } = await boot());
const pieces = cut(frame, 2048);
const run = sliced(C, "READY", pieces);
check("sliced: the same stores as whole", digest(stores) === whole, true);
check("sliced: the same handler calls", got, wholeGot);
ok(`sliced: ${pieces.length} pieces, the stores fed over ${run.calls} fluxStep calls`, pieces.length > 50 && run.calls >= 8, `${pieces.length} ${run.calls}`);
const growing = run.seen.filter((x, i) => i > 0 && (x.users > run.seen[i - 1].users || x.guilds > run.seen[i - 1].guilds)).length;
ok("sliced: between two calls the stores are part fed (users and guilds grow step by step)", growing >= 5 && run.seen[0].guilds < 30, JSON.stringify(run.seen.slice(0, 4)));
ok("each run logged READY once", logs.filter(l => l.includes("stores: READY as user1: 1500 users, 30 guilds")).length === 2, logs.join("\n"));

// The pieces are put back as JSON.parse reads the text: a key again keeps its first place and takes
// the later value, __proto__ is an own key, escaped keys are read.
({ C, got } = await boot());
let payload;
// (CHANNEL_DELETE: Flux gets the payload as it is, as action.channel)
C.fluxListeners.set("CHANNEL_DELETE", new Set([a => { payload = a.channel; }]));
const raw = '{"t":"CHANNEL_DELETE","d":{"a":1,"__proto__":{"p":1},"k\\u0041":[1,[2,{"x":"]}"}]],"a":2,"z":{}}}';
C.fluxBegin("CHANNEL_DELETE");
for (const p of [["2", "", ""], ["0", "", '{"t":"CHANNEL_DELETE"}'], ["2", '"d"', ""], ["0", "", '{"a":1,"__proto__":{"p":1}}'], ["3", '"k\\u0041"', ""],
    ["1", "", "[1]"], ["3", "", ""], ["1", "", '[2,{"x":"]}"}]'], ["4", "", ""], ["4", "", ""], ["0", "", '{"a":2}'], ["2", '"z"', ""], ["4", "", ""], ["4", "", ""], ["4", "", ""]])
    C.fluxPiece(...p);
while (C.fluxStep() === "more") { }
const want = JSON.parse(raw).d;
check("pieces: keys, order and values as JSON.parse", JSON.stringify(Object.entries(payload)), JSON.stringify(Object.entries(want)));
ok("pieces: __proto__ is an own key, not the prototype", Object.hasOwn(payload, "__proto__") && Object.getPrototypeOf(payload) === Object.prototype);

// A piece that is not JSON: reported once, nothing handed on; fluxAbort drops what was there.
({ C, got } = await boot());
C.fluxBegin("READY");
C.fluxPiece("2", "", "");
C.fluxPiece("0", "", "{broken");
C.fluxPiece("4", "", "");
check("a broken piece: nothing handed on", [C.fluxStep(), got], ["", []]);
C.fluxBegin("READY");
C.fluxPiece("2", "", "");
C.fluxAbort();
check("fluxAbort: no step left", [C.fluxStep(), got], ["", []]);

// A rewrite fed the stores two events ahead of their jobs (feedEarly): the stores have them at once;
// each job then hands its event to the handlers without feeding the stores again, with what the
// stores knew before it (a voice move's oldChannelId).
({ C, got } = await boot());
const frameOf = (t, dd) => JSON.stringify({ t, s: 1, op: 0, d: dd });
C.flux("GUILD_CREATE", frameOf("GUILD_CREATE", { id: "g1", member_count: 10, channels: [] }));
C.flux("VOICE_STATE_UPDATE", frameOf("VOICE_STATE_UPDATE", { user_id: "u9", guild_id: "g1", channel_id: "v1", session_id: "x" }));
const adds = [], moves = [];
C.fluxListeners.set("GUILD_MEMBER_ADD", new Set([a => adds.push(a.userId ?? a.user?.id)]));
C.fluxListeners.set("VOICE_STATE_UPDATES", new Set([a => moves.push(`${a.voiceStates[0].oldChannelId}>${a.voiceStates[0].channelId}`)]));
const add = frameOf("GUILD_MEMBER_ADD", { guild_id: "g1", user: { id: "u7", username: "seven" } });
const move = frameOf("VOICE_STATE_UPDATE", { user_id: "u9", guild_id: "g1", channel_id: "v2", session_id: "x" });
const move2 = frameOf("VOICE_STATE_UPDATE", { user_id: "u9", guild_id: "g1", channel_id: "v3", session_id: "x" });
C.feedEarly("1", "GUILD_MEMBER_ADD", add);
C.feedEarly("2", "VOICE_STATE_UPDATE", move);
C.feedEarly("3", "VOICE_STATE_UPDATE", move2);
check("fed ahead: the stores have the events before their jobs ran", [stores.GuildMemberCountStore.getMemberCount("g1"), C.voiceChannelOf("u9"), adds, moves], [11, "v3", [], []]);
C.flux("GUILD_MEMBER_ADD", add, "1");
C.flux("VOICE_STATE_UPDATE", move, "2");
C.flux("VOICE_STATE_UPDATE", move2, "3");
check("then the jobs: handlers once each, stores not fed twice, oldChannelId as it was", [stores.GuildMemberCountStore.getMemberCount("g1"), adds, moves], [11, ["u7"], ["v1>v2", "v2>v3"]]);
C.flux("GUILD_MEMBER_ADD", frameOf("GUILD_MEMBER_ADD", { guild_id: "g1", user: { id: "u8" } }), "4");
check("a job that was not fed ahead feeds the stores itself", stores.GuildMemberCountStore.getMemberCount("g1"), 12);

done();
