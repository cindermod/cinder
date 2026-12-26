// Node test: voice states of an account in 150 servers with 100 people in voice in each. Every one that
// comes in, and every question about a user, must not go through all servers, and a big server's list
// is taken in steps, so that Discord gets its turn in between. Counted as steps of Map iterators.
// Run: node runtime/test/voicestatestore_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1000;
const C = bootCinder({ now: () => clock, pluginEnabled: () => true });
const { VoiceStateStore: V, ApplicationStreamingStore: S, SelectedChannelStore, GuildMemberStore: M, UserStore, PresenceStore } = await bundle("cinder/stores");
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
few("who is in a channel", () => V.getVoiceStatesForChannel("g4v"), 2 * EACH);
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
gateway("READY", { user: { id: "other", username: "o" }, guilds: [] });
check("another account", where("u9_1"), [undefined, undefined]);
iterator.next = next;

// A start as Discord does it: READY says nothing about voice, READY_SUPPLEMENTAL right behind it does, for every server.
const bare = id => ({ id, roles: [], channels: [{ id: `${id}v`, type: 2, name: "v" }] });
const ready = (session_id, id = "me") => gateway("READY", { user: { id, username: id }, users: [{ id: "a", username: "ann" }], session_id, guilds: [bare("one"), bare("two"), bare("three")] });
const signIn = supplemental => { ready("mine2"); gateway("READY_SUPPLEMENTAL", supplemental); };
const inVoice = (user_id, channel_id) => ({ user_id, channel_id, session_id: `s-${user_id}` });
signIn({
    guilds: [{ id: "one", voice_states: [inVoice("a", "onev")] }, { id: "two", voice_states: [inVoice("b", "twov"), inVoice("c", "twov")] }, { id: "three" }],
    merged_members: [[{ user_id: "a", nick: "Annie", roles: [] }], [{ user_id: "b", nick: "Bo", roles: [] }], []],
});
check("in voice since before the start, in every server", [where("a"), where("b"), Object.keys(V.getVoiceStatesForChannel("twov"))], [["one", "onev"], ["two", "twov"], ["b", "c"]]);
check("since when isn't known", V.getVoiceStateForUser("a").connectedAt, null);
check("with their names in the server", [M.getNick("one", "a"), M.getNick("two", "b")], ["Annie", "Bo"]);
check("somebody whose name didn't come is no user: they can still be asked for", [UserStore.getUser("a").username, UserStore.getUser("b")], ["ann", undefined]);
gateway("VOICE_STATE_UPDATE", { guild_id: "three", user_id: "d", channel_id: "threev", session_id: "s-d" });
signIn({ guilds: [{ id: "one", voice_states: [] }, { id: "two", voice_states: [inVoice("c", "twov")] }, { id: "three" }], merged_members: [[], [{ user_id: "c", roles: [] }, { user_id: "e", roles: [] }]] });
check("after a new sign-in: who left meanwhile is gone, a server without a list stays", [where("a"), where("b"), where("c"), where("d")],
    [[undefined, undefined], [undefined, undefined], ["two", "twov"], ["three", "threev"]]);
check("somebody without a name is a member only while they are in voice", ["b", "c", "e"].map(u => M.isMember("two", u)), [false, true, false]);
gateway("READY_SUPPLEMENTAL", { guilds: [null, {}, { id: "one", voice_states: [null, {}] }], merged_members: [null, null, [null, {}]] });
gateway("READY_SUPPLEMENTAL", {});
check("one with nothing usable in it changes nothing else", where("c"), ["two", "twov"]);
const big = Array.from({ length: 5000 }, (_, i) => inVoice(`p${i}`, "onev"));
parts = [...C.storeSteps("READY_SUPPLEMENTAL", { guilds: [{ id: "one", voice_states: big }] })].length;
check("5,000 people: in steps", [parts >= 15, Object.keys(V.getVoiceStates("one")).length], [true, 5000]);

// What came between READY and READY_SUPPLEMENTAL is newer than its lists.
const now = (user_id, guild, channel_id, session_id = `s-${user_id}`, more) => gateway("VOICE_STATE_UPDATE", { guild_id: guild, user_id, channel_id, session_id, ...more });
const lists = (one, two = []) => ({ guilds: [{ id: "one", voice_states: one }, { id: "two", voice_states: two }] });
ready("mine3");
now("late", "one", "onev"); now("gone", "one", null); now("moved", "two", "twov");
gateway("PASSIVE_UPDATE_V2", { guild_id: "one", updated_voice_states: [inVoice("batch", "onev")], removed_voice_states: ["gone2"] });
gateway("READY_SUPPLEMENTAL", lists(["gone", "gone2", "moved", "p1"].map(u => inVoice(u, "onev"))));
check("joined, left and moved before the lists came", ["late", "batch", "gone", "gone2", "moved", "p1", "p2"].map(u => where(u)[0]), ["one", "one", undefined, undefined, "two", "one", undefined]);
now("gone", "one", "onev"); now("p1", "one", null);
signIn(lists([inVoice("p1", "onev")]));
check("that holds for one connection only", [where("gone")[0], where("p1")[0]], [undefined, "one"]);

// The server sent ahead has a list of its own: Discord's client takes the later one there too.
gateway("INITIAL_GUILD", { ...bare("one"), voice_states: [inVoice("a", "onev"), inVoice("b", "onev")] });
ready("mine4");
now("b", "one", null);
check("the server sent ahead: its own list until then", ["a", "b"].map(u => where(u)[0]), ["one", undefined]);
gateway("READY_SUPPLEMENTAL", lists([inVoice("b", "onev"), inVoice("c", "onev")]));
check("then the later one", ["a", "b", "c"].map(u => where(u)[0]), [undefined, undefined, "one"]);
gateway("INITIAL_GUILD", { ...bare("one"), voice_states: [inVoice("a", "onev")] });
ready("theirs", "me2");
gateway("READY_SUPPLEMENTAL", lists([inVoice("a", "onev")]));
check("another account signs in: its lists count, nothing of the one before stays", ["a", "b"].map(u => where(u)[0]), ["one", undefined]);
ready("mine6");

// A bot can be in voice in several servers at once.
const inBoth = () => [V.getVoiceState("one", "bot")?.channelId, V.getVoiceState("two", "bot")?.channelId];
gateway("READY_SUPPLEMENTAL", lists([inVoice("bot", "onev")], [inVoice("bot", "twov")]));
check("a bot in two servers is in both", [inBoth(), Object.keys(V.getVoiceStatesForChannel("onev")), where("bot")], [["onev", "twov"], ["bot"], ["two", "twov"]]);
const bot = { member: { user: { id: "bot", username: "bot", bot: true }, roles: [] } };
check("in the channel of each", ["onev", "twov", "threev"].map(c => V.isInChannel(c, "bot")), [true, true, false]);
now("bot", "one", "onev", "s", { self_mute: true, ...bot });
check("and stays there when it mutes in one", [inBoth(), where("bot")], [["onev", "twov"], ["one", "onev"]]);
now("bot", "one", null, "s", bot);
check("leaves one: still in the other", [inBoth(), where("bot")], [[undefined, "twov"], ["two", "twov"]]);
now("bot", "two", null, "s", bot);
check("leaves the last one", [inBoth(), where("bot")], [[undefined, undefined], [undefined, undefined]]);

// You, in voice while the connection was lost: the lists still have you with the session before.
clock = 100_000;
now("me", "one", "onev", "mine6");
clock += 60_000;
ready("mine7");
gateway("READY_SUPPLEMENTAL", lists([{ user_id: "me", channel_id: "onev", session_id: "mine6" }]));
check("until Discord has the new session you are in no channel here", SelectedChannelStore.getVoiceChannelId(), undefined);
now("me", "one", "onev", "mine7");
clock += 1000;
check("then you are, and the call's time went on", [SelectedChannelStore.getVoiceChannelId(), C.myVoiceElapsed()], ["onev", 61_000]);
ready("mine8");
now("me", "one", "onev", "mine8");
gateway("READY_SUPPLEMENTAL", lists([{ user_id: "me", channel_id: "onev", session_id: "mine7" }]));
check("also when the new session is said before the lists", [SelectedChannelStore.getVoiceChannelId(), C.myVoiceElapsed()], ["onev", 61_000]);
now("me", "one", null, "mine8");
ready("mine9");
gateway("READY_SUPPLEMENTAL", lists([{ user_id: "me", channel_id: "onev", session_id: "phone" }]));
check("on your phone at the start: you are in voice, but not here", [where("me"), SelectedChannelStore.getVoiceChannelId(), C.myVoiceElapsed()], [["one", "onev"], undefined, -1]);

// Plugins hear of changes only, not of everybody who was there already; what is drawn is asked for once.
const heard = [];
C.fluxListeners.set("VOICE_STATE_UPDATES", new Set([a => heard.push(...a.voiceStates.map(v => `${v.userId}: ${v.oldChannelId}>${v.channelId}`))]));
let told = 0;
PresenceStore.addChangeListener(() => told++);
clock += 400; C.tick(); told = 0;
signIn(lists([inVoice("a", "onev"), inVoice("b", "onev")]));
clock += 400; C.tick(); clock += 400; C.tick();
check("nobody is announced at the start, and lists are drawn again once", [heard, told], [[], 1]);
now("a", "one", null);
check("who leaves then was there", heard, ["a: onev>undefined"]);
gateway("READY_SUPPLEMENTAL", lists([inVoice("dj", "onev")], [inVoice("dj", "twov")]));
heard.length = 0;
now("dj", "one", null, "s", { member: { user: { id: "dj", username: "dj", bot: true }, roles: [] } });
check("a bot in two servers leaves one: from the channel there", heard, ["dj: onev>undefined"]);
clock += 400; C.tick(); told = 1;
signIn({ guilds: [{ id: "one" }] });
clock += 400; C.tick();
check("nothing about voice: nothing drawn again", told, 1);
done();
