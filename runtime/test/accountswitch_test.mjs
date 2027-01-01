// Node test: cinder/stores on an account switch. A READY for another account than the last one
// clears what was known only through the old account (guilds, channels, members, relationships,
// messages, read states, presences, sessions, the selection, favourites) and bumps
// accountGeneration(); users stay. A READY of the same account (a reconnect) refreshes the relationship list.
// Cinder's own requests and timers started for one account (message history, favourites, the
// Spotify token) do nothing for another; listeners hear of a switch once the new identity is set.
// Run: node runtime/test/accountswitch_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const rest = [];
let held = false;
let clock = 1000;
const C = bootCinder({
    now: () => clock, changesHeld: () => held, pluginEnabled: () => true,
    rest: (id, method, url) => { rest.push({ id, method, url }); return true; },
});
const [S] = await bundle(["cinder/stores"]);
const { accountGeneration, UserStore, ChannelStore, GuildStore, GuildMemberStore, RelationshipStore, PresenceStore, SessionsStore,
    MessageStore, ReadStateStore, SelectedChannelStore, EmojiStore } = S;
C.sync();
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
// Answers the first request not answered yet whose URL starts with `url`.
const answer = (url, status, body) => {
    const r = rest.find(x => !x.done && x.url.startsWith(url));
    if (!r) throw new Error(`no request for ${url}: ${rest.map(x => x.url).join(", ")}`);
    r.done = true;
    globalThis.__cinderRestDone(r.id, status, JSON.stringify(body), status === 200 ? "" : `HTTP ${status}`);
};
const asked = url => rest.filter(x => x.url.startsWith(url)).length;
const settle = async () => { for (let i = 0; i < 3; i++) { C.tick(); for (let j = 0; j < 3; j++) await new Promise(r => setImmediate(r)); } };

// Account A: guild 10 with channel 11 and member 2, DM 12 with user 2, friend 2 (nickname),
// ignored 3, blocked 4; a read state, a session, a presence and a message.
const readyA = () => flux("READY", {
    user: { id: "1", username: "alice" }, session_id: "sA",
    users: [{ id: "2", username: "bob" }, { id: "3", username: "carl" }],
    guilds: [{ id: "10", name: "A's guild", roles: [], channels: [{ id: "11", type: 0, name: "general", guild_id: "10" }], members: [{ user: { id: "2" }, roles: [] }] }],
    private_channels: [{ id: "12", type: 1, recipient_ids: ["2"] }],
    relationships: [{ id: "2", type: 1, nickname: "bobby", user: { id: "2", username: "bob" } }, { id: "3", type: 0, user_ignored: true }, { id: "4", type: 2 }],
    read_state: { entries: [{ id: "11", last_message_id: "500" }], partial: false },
    sessions: [{ session_id: "sA", status: "online", client_info: { client: "desktop", os: "windows" }, activities: [] }],
});
readyA();
flux("PRESENCE_UPDATE", { user: { id: "2" }, status: "dnd", client_status: { desktop: "dnd" }, activities: [] });
flux("MESSAGE_CREATE", { id: "600", channel_id: "11", guild_id: "10", content: "hi", author: { id: "2", username: "bob" } });
C.setSelected("11", "10");
const snapshotA = () => [
    !!GuildStore.getGuild("10"), !!ChannelStore.getChannel("11"), ChannelStore.getDMFromUserId("2") ?? null, !!GuildMemberStore.getMember("10", "2"),
    RelationshipStore.getRelationshipType("2"), RelationshipStore.getNickname("2") ?? null, RelationshipStore.isIgnored("3"), RelationshipStore.isBlocked("4"),
    PresenceStore.getStatus("2"), SessionsStore.getSessions()?.sA ? 1 : Object.keys(SessionsStore.getSessions() ?? {}).length,
    !!MessageStore.getMessage("11", "600"), ReadStateStore.lastMessageId?.("11") ?? ReadStateStore.getReadStateSnapshot?.("11") ?? "n/a",
    SelectedChannelStore.getChannelId() ?? null,
];
const fullA = snapshotA();
check("account A is known", fullA.slice(0, 11), [true, true, "12", true, 1, "bobby", true, true, "dnd", 1, true]);
check("generation 0 before any switch", accountGeneration(), 0);

// ---- a reconnect with the same data keeps everything
readyA();
check("a READY of the same account: nothing dropped", snapshotA(), fullA);
check("... generation unchanged", accountGeneration(), 0);

// A removed nickname must not reappear beside a name in chat, in voice or in a group DM.
const details = () => [RelationshipStore.isFriend("5"), RelationshipStore.isIgnored("5"), RelationshipStore.getNickname("5") ?? null];
for (const key of [{ id: "5" }, { user_id: "5" }, { user: { id: "5", username: "eve" } }]) {
    flux("RELATIONSHIP_ADD", { ...key, type: 1, nickname: "ev" });
    flux("RELATIONSHIP_UPDATE", { ...key, user_ignored: true });
    check("partial change keeps nickname", details(), [true, true, "ev"]);
    flux("RELATIONSHIP_REMOVE", key);
    check("removal forgets all relationship fields", details(), [false, false, null]);
    flux("RELATIONSHIP_ADD", { ...key, type: 1 });
    check("adding again starts without the old nickname", details(), [true, false, null]);
    flux("RELATIONSHIP_REMOVE", key);
}
check("other relationships are unchanged", snapshotA(), fullA);

const reconnect = fields => flux("READY", { user: { id: "1", username: "alice" }, session_id: "sA", ...fields });
flux("RELATIONSHIP_ADD", { id: "5", type: 1, nickname: "ev", user_ignored: true });
reconnect({});
reconnect({ partial: true, relationships: [] });
check("missing and partial lists preserve known relationships", details(), [true, true, "ev"]);
reconnect({ relationships: [{ user_id: "5", type: 1, nickname: null, user_ignored: false }] });
check("reconnecting can clear individual fields", details(), [true, false, null]);
check("offline removal is reflected on reconnect", [RelationshipStore.isFriend("2"), RelationshipStore.getNickname("2") ?? null,
    RelationshipStore.isIgnored("3"), RelationshipStore.isBlocked("4")], [false, null, false, false]);
reconnect({ relationships: [{ id: "5", type: null }] });
check("missing type keeps the existing relationship", RelationshipStore.isFriend("5"), true);
flux("RELATIONSHIP_UPDATE", { id: "5", type: 0 });
check("zero is a valid type", RelationshipStore.getMutableRelationships().get("5"), 0);
flux("RELATIONSHIP_UPDATE", { id: "6", nickname: "old", user_ignored: true });
reconnect({ relationships: [] });
check("partial entries were also removed", [RelationshipStore.isIgnored("6"), RelationshipStore.getNickname("6") ?? null], [false, null]);
check("a complete empty list removes the last record", RelationshipStore.getMutableRelationships().size, 0);
readyA();

// ---- favourites asked for under A, answered after the switch: dropped
EmojiStore.getDisambiguatedEmojiContext?.().favoriteEmojisWithoutFetchingLatest;
await settle();
const favReq = rest.find(r => r.url.startsWith("/users/@me/settings-proto/2"));
check("A's favourites were asked for", !!favReq, true);

// ---- A -> B
let changes = 0, seenAtSwitch = null;
for (const st of [ChannelStore, GuildStore, RelationshipStore, MessageStore, SelectedChannelStore]) st.addChangeListener(() => changes++);
MessageStore.addChangeListener(() => { seenAtSwitch ??= [accountGeneration(), UserStore.getCurrentUser()?.id]; });
flux("READY", {
    user: { id: "7", username: "bea" }, session_id: "sB", users: [], guilds: [{ id: "20", name: "B's guild", roles: [], channels: [{ id: "21", type: 0, name: "lobby", guild_id: "20" }] }],
    private_channels: [], relationships: [{ id: "8", type: 1, user: { id: "8", username: "dan" } }], read_state: { entries: [], partial: false }, sessions: [],
});
check("A -> B: generation 1", accountGeneration(), 1);
check("... A's guild, channel, DM and member gone", [GuildStore.getGuild("10") ?? null, ChannelStore.getChannel("11") ?? null, ChannelStore.getDMFromUserId("2") ?? null, GuildMemberStore.getMember("10", "2") ?? null], [null, null, null, null]);
check("... A's friend, nickname, ignored and blocked gone", [RelationshipStore.getRelationshipType("2"), RelationshipStore.getNickname("2") ?? null, RelationshipStore.isIgnored("3"), RelationshipStore.isBlocked("4")], [0, null, false, false]);
check("... A's presences, sessions, messages and selection gone", [PresenceStore.getStatus("2"), Object.keys(SessionsStore.getSessions() ?? {}).length, MessageStore.getMessage("11", "600") ?? null, SelectedChannelStore.getChannelId() ?? null], ["offline", 0, null, null]);
check("... B's own READY is in", [!!GuildStore.getGuild("20"), !!ChannelStore.getChannel("21"), RelationshipStore.isFriend("8"), UserStore.getCurrentUser()?.id], [true, true, true, "7"]);
check("... users stay (a user is the same whoever asks)", UserStore.getUser("2")?.username, "bob");
check("... the stores told their listeners", changes >= 5, true);
check("... after the new identity was set (B's id with B's generation)", seenAtSwitch, [1, "7"]);

// B asks for its favourites while A's request is still on its way: B gets its own request.
EmojiStore.getDisambiguatedEmojiContext().favoriteEmojisWithoutFetchingLatest;
await settle();
check("B's favourites are asked for while A's request is on its way", asked("/users/@me/settings-proto/2"), 2);
// A's request fails late: no retry wait for B, and B's answer is B's.
globalThis.__cinderRestDone(favReq.id, 500, "{}", "HTTP 500");
favReq.done = true;
await settle();
const favProto = ids => { const enc = new TextEncoder(); const inner = ids.flatMap(x => { const b = enc.encode(x); return [0x0a, b.length, ...b]; });
    return Buffer.from([0x2a, inner.length, ...inner]).toString("base64"); };
answer("/users/@me/settings-proto/2", 200, { settings: favProto(["🍕"]) });
await settle();
check("... A's late failure changes nothing; B's answer is B's favourites",
    EmojiStore.getDisambiguatedEmojiContext().favoriteEmojisWithoutFetchingLatest, ["🍕"]);

// ---- B -> A: only A's new READY, nothing of B's, nothing of A's old state beyond it
flux("READY", {
    user: { id: "1", username: "alice" }, session_id: "sA2", users: [], guilds: [], private_channels: [],
    relationships: [{ id: "4", type: 2 }], read_state: { entries: [], partial: false }, sessions: [],
});
check("B -> A: generation 2", accountGeneration(), 2);
check("... B's guild and friend gone", [GuildStore.getGuild("20") ?? null, RelationshipStore.isFriend("8")], [null, false]);
check("... A's state is what this READY says (old friend 2 not back, blocked 4 is)", [RelationshipStore.getRelationshipType("2"), RelationshipStore.isBlocked("4"), GuildStore.getGuild("10") ?? null], [0, true, null]);

// ---- Cinder's history request for an unseen message (C.wantMessage), from A's switch to B
const msgA = id => [{ id, channel_id: "11", guild_id: "10", content: "A's secret", author: { id: "2", username: "bob" } }];
readyA();   // generation 3, A again
C.setSelected("11", "10");
C.wantMessage("501");
clock += 310; await settle();
check("A asks for channel 11's history around 501", asked("/channels/11/messages"), 1);
flux("READY", { user: { id: "7", username: "bea" }, session_id: "sB", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
answer("/channels/11/messages", 200, msgA("501"));
await settle();
check("A's history answer landing under B: not stored", MessageStore.getMessage("11", "501") ?? null, null);

readyA();   // generation 5
C.setSelected("11", "10");
clock += 31_000;
C.wantMessage("502");                         // its timer is on its way...
flux("READY", { user: { id: "7", username: "bea" }, session_id: "sB", users: [], guilds: [{ id: "20", name: "B's guild", roles: [], channels: [{ id: "21", type: 0, name: "lobby", guild_id: "20" }] }], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
clock += 310; await settle();                 // ...and fires under B
check("A's timer firing under B: B doesn't ask for A's channel", asked("/channels/11/messages"), 1);
C.setSelected("21", "20");
C.wantMessage("503");
clock += 310; await settle();
check("... and B can ask for its own", asked("/channels/21/messages"), 1);

held = true;
answer("/channels/21/messages", 200, [{ id: "503", channel_id: "21", content: "test", author: { id: "7" } }]);
await settle();
check("a second account appeared during the lookup: ignore its answer", MessageStore.getMessage("21", "503") ?? null, null);
clock += 31_000;
C.setSelected("22", "20");
C.wantMessage("504");
held = false;
clock += 310; await settle();
check("a request from an uncertain account is never queued", asked("/channels/22/messages"), 0);
C.wantMessage("505");
held = true;
clock += 310; await settle();
check("a second account appeared before the timer fired: no request", asked("/channels/22/messages"), 0);
held = false;
C.wantMessage("506");
clock += 310; await settle();
check("after confirmation the same channel can ask again", asked("/channels/22/messages"), 1);

C.setSelected("23", "20");
C.wantMessage("507");
C.setSelected("24", "20");
C.wantMessage("508");
clock += 310; await settle();
check("a quick channel switch keeps the new lookup", [asked("/channels/23/messages"), asked("/channels/24/messages")], [0, 1]);

// ---- voice: the time A joined isn't B's
readyA();
flux("VOICE_STATE_UPDATE", { user_id: "1", channel_id: "11", guild_id: "10", session_id: "sA" });
clock += 400;
check("A in voice: the call timer runs", C.myVoiceElapsed(), 400);
flux("READY", { user: { id: "7", username: "bea" }, session_id: "sB", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
clock += 100;
check("B, not in voice: no call timer", C.myVoiceElapsed(), -1);

// ---- the Spotify token: asked for as A, landing under B, is not B's
const spotifyFetches = [];
globalThis.fetch = async (url, opts) => { spotifyFetches.push([String(url), opts?.headers?.Authorization]); return { status: 200, ok: true, json: async () => ({ id: "t", album: { id: "al", name: "Album", images: [] } }) }; };
const spotifySession = track => [{ session_id: "all", status: "online", activities: [{ type: 2, name: "Spotify", sync_id: track, details: "song", state: "artist" }] }];
readyA();
flux("SESSIONS_REPLACE", spotifySession("trackA"));
await settle();
check("a Spotify activity alone asks nobody, not even with every plugin on", [asked("/users/@me/connections"), spotifyFetches.length], [0, 0]);
const trackOfA = S.SpotifyStore.loadTrack();
await settle();
check("A's Spotify activity without metadata: A's connections asked for", asked("/users/@me/connections"), 1);
flux("READY", { user: { id: "7", username: "bea" }, session_id: "sB", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
answer("/users/@me/connections", 200, [{ type: "spotify", id: "connA" }]);
await settle();
check("A's connections landing under B: A's access token is never asked for", asked("/users/@me/connections/spotify/connA"), 0);
check("the track A asked for is not given to B", await trackOfA, undefined);
flux("SESSIONS_REPLACE", spotifySession("trackB"));
const trackOfB = S.SpotifyStore.loadTrack();
await settle();
answer("/users/@me/connections", 200, [{ type: "spotify", id: "connB" }]);
await settle();
answer("/users/@me/connections/spotify/connB/access-token", 200, { access_token: "tokB" });
await settle(); await settle();
check("B's track is looked up with B's token only", spotifyFetches.map(f => f[1]), ["Bearer tokB"]);
check("and B gets its album", (await trackOfB)?.album?.id, "al");
// B's next track: its Spotify answer is held, A signs in, then the answer is a 401 (token expired).
// The lookup was B's: no new token (A's connections not asked), no retry with A's.
let release401;
globalThis.fetch = (url, opts) => { spotifyFetches.push([String(url), opts?.headers?.Authorization]);
    return new Promise(res => { release401 = () => res({ status: 401, ok: false, json: async () => ({}) }); }); };
flux("SESSIONS_REPLACE", spotifySession("trackB2"));
S.SpotifyStore.loadTrack();
await settle();
check("B's second track asked with B's token", spotifyFetches.at(-1), ["https://api.spotify.com/v1/tracks/trackB2", "Bearer tokB"]);
const connectionsBefore = asked("/users/@me/connections");
readyA();
release401();
await settle(); await settle();
check("B's 401 landing under A: no new token asked for, no retry",
    [asked("/users/@me/connections") - connectionsBefore, spotifyFetches.length], [0, 2]);
done();
