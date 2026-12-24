// Node test: voice states of an account in 150 servers with 100 people in voice in each. Every one that
// comes in, and every question about a user, must not go through all servers, and a big server's list
// is taken in steps, so that Discord gets its turn in between. Counted as steps of Map iterators.
// Run: node runtime/test/voicestatestore_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1000;
const C = bootCinder({ now: () => clock, pluginEnabled: () => true });
const { VoiceStateStore: V, ApplicationStreamingStore: S, SelectedChannelStore, GuildMemberStore } = await bundle("cinder/stores");
const gateway = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));

const iterator = Object.getPrototypeOf(new Map().values()), next = iterator.next;
let steps = 0;
iterator.next = function () { steps++; return next.call(this); };
const counted = fn => { steps = 0; const r = fn(); return [r, steps]; };
const few = (name, fn, most) => { const [, n] = counted(fn); ok(`${name}: ${n} steps, at most ${most}`, n <= most); };

const GUILDS = 150, EACH = 100;
const guild = (g, each) => ({
    id: `g${g}`, roles: [], channels: [{ id: `g${g}v`, type: 2, name: "v" }, { id: `g${g}w`, type: 2, name: "w" }],
    voice_states: Array.from({ length: each }, (_, i) => ({ user_id: `u${g}_${i}`, channel_id: `g${g}v`, session_id: "s", self_stream: i === 3 })),
});
few("15,000 voice states at login", () => gateway("READY", { user: { id: "me", username: "me" }, session_id: "mine",
    guilds: Array.from({ length: GUILDS }, (_, g) => guild(g, EACH)), private_channels: [{ id: "dm", type: 1, recipient_ids: ["u1"] }] }), 2 * GUILDS * EACH);

const last = `u${GUILDS - 1}_7`;
few("someone moves", () => gateway("VOICE_STATE_UPDATE", { guild_id: `g${GUILDS - 1}`, user_id: last, channel_id: `g${GUILDS - 1}w`, session_id: "s" }), 10);
few("where a user is", () => V.getVoiceStateForUser(last), 5);
few("a user who is nowhere", () => V.getVoiceStateForUser("nobody"), 5);
few("a user's stream", () => S.getAnyStreamForUser(last), 5);
few("my own channel", () => SelectedChannelStore.getVoiceChannelId(), 5);

// A big server's list in steps.
const feed = C.storeSteps("GUILD_CREATE", guild("big", 5000));
let parts = 0, first;
for (const _ of feed) { first ??= Object.keys(V.getVoiceStates("gbig")).length; parts++; }
check("5,000 people in one server: in steps, all of them there after", [parts >= 15, first < 1000, Object.keys(V.getVoiceStates("gbig")).length], [true, true, 5000]);

// The answers.
const where = uid => [V.getVoiceStateForUser(uid)?.guildId, V.getVoiceStateForUser(uid)?.channelId];
check("moved within the server", [where(last), V.isInChannel(`g${GUILDS - 1}w`, last), V.isInChannel(`g${GUILDS - 1}v`, last)], [[`g${GUILDS - 1}`, `g${GUILDS - 1}w`], true, false]);
check("a stream", [S.getAnyStreamForUser("u4_3"), S.getAnyStreamForUser("u4_4"), S.getAnyStreamForUser("nobody")],
    [{ streamType: "guild", guildId: "g4", channelId: "g4v", ownerId: "u4_3" }, null, null]);
gateway("VOICE_STATE_UPDATE", { guild_id: "g2", user_id: "u1_1", channel_id: "g2v", session_id: "s" });
check("moved to another server: only there", [where("u1_1"), V.getVoiceState("g1", "u1_1")], [["g2", "g2v"], undefined]);
gateway("VOICE_STATE_UPDATE", { guild_id: "g2", user_id: "u1_1", channel_id: null, session_id: "s" });
check("left", [where("u1_1"), "u1_1" in V.getVoiceStatesForChannel("g2v")], [[undefined, undefined], false]);
gateway("VOICE_STATE_UPDATE", { guild_id: null, user_id: "u1", channel_id: "dm", session_id: "s", self_stream: true });
check("a call in a DM", [where("u1"), Object.keys(V.getVoiceStatesForChannel("dm")), S.getAnyStreamForUser("u1")?.streamType], [[null, "dm"], ["u1"], "call"]);
gateway("PASSIVE_UPDATE_V2", { guild_id: "g3", updated_voice_states: [{ user_id: "u1", channel_id: "g3w", session_id: "s" }], removed_voice_states: ["u3_1"] });
check("changes in a batch", [where("u1"), where("u3_1"), V.getVoiceStatesForChannel("dm")], [["g3", "g3w"], [undefined, undefined], {}]);
gateway("PASSIVE_UPDATE_V2", { guild_id: "g4", removed_voice_states: ["u1"] });
check("removed from a server they aren't in", where("u1"), ["g3", "g3w"]);
gateway("GUILD_CREATE", { ...guild(6, 0), voice_states: [] });
check("a server's list sent again, empty", [where("u6_1"), V.getVoiceStates("g6")], [[undefined, undefined], {}]);
gateway("GUILD_DELETE", { id: "g7" });
check("a server left", where("u7_1"), [undefined, undefined]);
gateway("VOICE_STATE_UPDATE", { guild_id: "g8", user_id: "x", channel_id: "unknown", session_id: "s" });
check("a channel the stores don't have", Object.keys(V.getVoiceStatesForChannel("unknown")), ["x"]);
gateway("VOICE_STATE_UPDATE", { guild_id: "g8", user_id: "me", channel_id: "g8v", session_id: "phone" });
check("me on another device", SelectedChannelStore.getVoiceChannelId(), undefined);
gateway("VOICE_STATE_UPDATE", { guild_id: "g8", user_id: "me", channel_id: "g8v", session_id: "mine" });
check("me here", SelectedChannelStore.getVoiceChannelId(), "g8v");
gateway("READY", { user: { id: "me", username: "m" }, session_id: "mine", users: [{ id: "early", username: "e" }], guilds: [guild(1, 0), guild(2, 0)].map(({ voice_states, ...g }) => g) });
gateway("READY_SUPPLEMENTAL", { guilds: [{ id: "g1", voice_states: [{ user_id: "early", channel_id: "g1v", session_id: "s" }] }, { id: "g2" }], merged_members: [[{ user_id: "early", nick: "E", roles: [] }], []] });
check("in voice before the login", [where("early"), GuildMemberStore.getNick("g1", "early")], [["g1", "g1v"], "E"]);
gateway("READY", { user: { id: "other", username: "o" }, guilds: [] });
check("another account", where("u9_1"), [undefined, undefined]);
iterator.next = next;
done();
