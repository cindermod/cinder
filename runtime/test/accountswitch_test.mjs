// Node test: cinder/stores on an account switch. A READY for another account than the last one
// clears what was known only through the old account (guilds, channels, members, relationships,
// messages, read states, presences, sessions, the selection, favourites) and bumps
// accountGeneration(); users stay. A READY of the same account (a reconnect) changes nothing.
// Run: node runtime/test/accountswitch_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const rest = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    rest: (id, method, url) => { rest.push({ id, method, url }); return true; },
});
const [S] = await bundle(["cinder/stores"]);
const { accountGeneration, UserStore, ChannelStore, GuildStore, GuildMemberStore, RelationshipStore, PresenceStore, SessionsStore,
    MessageStore, ReadStateStore, SelectedChannelStore, EmojiStore } = S;
C.sync();
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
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

// ---- a reconnect of the same account keeps everything
readyA();
check("a READY of the same account: nothing dropped", snapshotA(), fullA);
check("... generation unchanged", accountGeneration(), 0);

// ---- favourites asked for under A, answered after the switch: dropped
EmojiStore.getDisambiguatedEmojiContext?.().favoriteEmojisWithoutFetchingLatest;
await settle();
const favReq = rest.find(r => r.url.startsWith("/users/@me/settings-proto/2"));
check("A's favourites were asked for", !!favReq, true);

// ---- A -> B
let changes = 0;
for (const st of [ChannelStore, GuildStore, RelationshipStore, MessageStore, SelectedChannelStore]) st.addChangeListener(() => changes++);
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

// A's favourites answer lands now: not B's favourites.
globalThis.__cinderRestDone(favReq.id, 200, JSON.stringify({ settings: "" }), "");
await settle();
check("A's favourites answer after the switch is dropped (B's are asked for again)",
    [EmojiStore.getDisambiguatedEmojiContext?.().favoriteEmojisWithoutFetchingLatest?.length ?? 0, (await settle(), rest.filter(r => r.url.startsWith("/users/@me/settings-proto/2")).length)], [0, 2]);

// ---- B -> A: only A's new READY, nothing of B's, nothing of A's old state beyond it
flux("READY", {
    user: { id: "1", username: "alice" }, session_id: "sA2", users: [], guilds: [], private_channels: [],
    relationships: [{ id: "4", type: 2 }], read_state: { entries: [], partial: false }, sessions: [],
});
check("B -> A: generation 2", accountGeneration(), 2);
check("... B's guild and friend gone", [GuildStore.getGuild("20") ?? null, RelationshipStore.isFriend("8")], [null, false]);
check("... A's state is what this READY says (old friend 2 not back, blocked 4 is)", [RelationshipStore.getRelationshipType("2"), RelationshipStore.isBlocked("4"), GuildStore.getGuild("10") ?? null], [0, true, null]);
done();
