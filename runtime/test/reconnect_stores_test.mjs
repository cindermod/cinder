// What cinder/stores forgets when Discord signs in again after a lost connection: the servers, channels, groups and online
// states that went meanwhile, which nobody tells of. And what stays: a server in an outage, one that came ahead of READY,
// and everything while a list is only a part. RelationshipNotifier then tells of the servers and groups. Made-up names and ids.
// Run: node runtime/test/reconnect_stores_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1000;
const said = [];
const C = bootCinder({
    now: () => clock, pluginEnabled: name => name === "RelationshipNotifier", appFocused: () => false,
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined, notify: (title, body) => said.push(body),
});
const [S, , { FluxDispatcher }] = await bundle(["cinder/stores", "plugins/relationshipNotifier/index.ts", "@webpack/common"]);
const { ChannelStore, GuildAvailabilityStore, GuildMemberStore, GuildStore, MessageStore, PresenceStore, UserStore, VoiceStateStore } = S;
C.sync();
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const pass = ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); } };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));

const user = (id, username = `user${id}`) => ({ id, username, discriminator: "0" });
const ME = user("1", "alice"), FRIEND = user("2", "bob"), OTHER = user("3", "carol"), PASSER = user("4", "dan");
const text = (id, more) => ({ id, type: 0, name: `room-${id}`, ...more });
const lantern = more => ({ id: "10", data_mode: "full", properties: { name: "Lantern", owner_id: "2" }, roles: [{ id: "10", name: "@everyone" }, { id: "17", name: "Keepers" }],
    emojis: [{ id: "18", name: "lamp" }], channels: [text("11"), text("12"), text("13", { type: 2 })], threads: [], ...more });
const library = more => ({ id: "20", data_mode: "full", properties: { name: "Moth Library" }, roles: [{ id: "20", name: "@everyone" }], emojis: [{ id: "28", name: "moth" }], channels: [text("21")], threads: [], ...more });
const DM = { id: "31", type: 1, recipient_ids: ["2"] }, GROUP = { id: "32", type: 3, name: "Umbrella committee", recipient_ids: ["2", "3"] }, LAZY = { id: "33", type: 3, name: "Late tea", recipient_ids: ["3"] };
const online = (id, status = "online") => ({ user_id: id, status, client_status: { desktop: status }, activities: [] });
const ready = (guilds, more = {}) => flux("READY", {
    user: ME, session_id: "s", users: [FRIEND, OTHER], guilds, merged_members: guilds.map(() => [{ user_id: more.user?.id ?? "1", roles: [] }]), private_channels: [DM, GROUP],
    relationships: [{ id: "2", type: 1 }], read_state: { entries: [], partial: false }, ...more,
});
const supplemental = (friends = [], more = {}) => flux("READY_SUPPLEMENTAL", { guilds: [], merged_members: [], merged_presences: { friends, guilds: [] }, lazy_private_channels: [LAZY], ...more });
const signIn = async (guilds = [lantern(), library()], more, friends = [online("2")], late) => { ready(guilds, more); await flush(); supplemental(friends, late); await flush(); return said.splice(0); };
const servers = () => Object.keys(GuildStore.getGuilds()).sort();
const rooms = gid => Object.keys(ChannelStore.getMutableGuildChannelsForGuild(gid)).sort();
const groups = () => ChannelStore.getSortedPrivateChannels().map(c => c.id).sort();
const say = (channel_id, id, author = PASSER) => flux("MESSAGE_CREATE", { id, channel_id, content: "x", author, mentions: [] });

check("the first sign-in has nothing to tell", await signIn(), []);
check("everything is there, also the group that comes late", [servers(), rooms("10"), groups()], [["10", "20"], ["11", "12", "13"], ["31", "32", "33"]]);
await signIn();
check("the same again: nothing goes", [servers(), rooms("10"), rooms("20"), groups(), PresenceStore.getStatus("2")], [["10", "20"], ["11", "12", "13"], ["21"], ["31", "32", "33"], "online"]);

// ---- a server you left
flux("VOICE_STATE_UPDATE", { guild_id: "20", user_id: "3", channel_id: "21" });
say("21", "501");
check("one that is gone is told", await signIn([lantern()]), ["You are no longer in the server Moth Library."]);
check("... and gone with all it had", [servers(), ChannelStore.getChannel("21"), rooms("20"), GuildMemberStore.getMembers("20"), MessageStore.getMessage("21", "501"), C.emojiById("28"), VoiceStateStore.getVoiceStates("20")],
    [["10"], undefined, [], [], undefined, undefined, {}]);
ok("the other one keeps what it has", GuildStore.getGuild("10").name === "Lantern" && !!C.emojiById("18") && rooms("10").length === 3);
check("told once", await signIn([lantern()]), []);

// ---- a server that can't be reached
await signIn();
check("one that is only unavailable stays", [await signIn([lantern(), { id: "20", unavailable: true }]), servers(), rooms("20"), GuildAvailabilityStore.unavailableGuilds], [[], ["10", "20"], ["21"], ["20"]]);
flux("GUILD_CREATE", library({ channels: [text("22")] }));
check("... and has what it has now when it is back", [rooms("20"), GuildAvailabilityStore.unavailableGuilds], [["22"], []]);
flux("GUILD_DELETE", { id: "20", unavailable: true });
check("one that goes down while you are connected stays too", [servers(), rooms("20")], [["10", "20"], ["22"]]);
flux("GUILD_CREATE", library());

// ---- channels, threads and roles
flux("THREAD_CREATE", { id: "14", type: 11, parent_id: "11", guild_id: "10", name: "still there" });
flux("THREAD_CREATE", { id: "15", type: 11, parent_id: "12", guild_id: "10", name: "gone with its channel" });
say("12", "502");
await signIn([lantern({ channels: [text("11", { name: "renamed" }), text("13", { type: 2 }), text("16")], roles: [{ id: "10", name: "@everyone" }] }), library()]);
check("a deleted channel goes with its threads; a thread nobody named stays with its channel", rooms("10"), ["11", "13", "14", "16"]);
check("... and its messages", [MessageStore.getMessage("12", "502"), ChannelStore.getChannel("11").name], [undefined, "renamed"]);
check("a role that is gone", Object.keys(GuildStore.getRoles("10")), ["10"]);
await signIn([lantern({ channels: [] }), library({ channels: [], data_mode: undefined })]);
check("a server without any channel now, and one that doesn't say whether that is all", [rooms("10"), rooms("20")], [[], ["21"]]);

// ---- a list that is only a part of it
const all = () => [servers(), rooms("10"), rooms("20"), groups()];
await signIn();
const before = all();
for (const [what, guilds, more] of [
    ["READY says so", [], { partial: true, private_channels: [] }],
    ["only the read states that changed", [], { read_state: { entries: [], partial: true }, private_channels: [] }],
    ["servers with only what changed", [lantern({ data_mode: "partial", channels: [] })], { private_channels: [] }],
    ["a server's channels that changed", [lantern({ data_mode: "partial", channels: [text("11")] }), library()], {}],
    ["no lists at all", undefined, { guilds: undefined, merged_members: undefined, private_channels: undefined }],
]) check(`${what}: nothing goes`, [await signIn(guilds ?? [], more), all()], [[], before]);
check("without a list of DMs they stay", [await signIn(undefined, { private_channels: undefined }), groups()], [[], ["31", "32", "33"]]);

// ---- groups and DMs
check("a group and a DM that are gone", [await signIn(undefined, { private_channels: [] }), groups()], [["You are no longer in the group Umbrella committee."], ["33"]]);
await signIn();
ready([lantern(), library()], { private_channels: [DM] });
await flush();
check("before the rest of the list has come nothing is said about them", [said.splice(0), groups()], [[], ["31", "32", "33"]]);
flux("CHANNEL_CREATE", GROUP);
supplemental([online("2")]);
await flush();
check("one that is back by then stays", [said.splice(0), groups()], [[], ["31", "32", "33"]]);
check("the one that came late is gone", [await signIn(undefined, {}, [online("2")], { lazy_private_channels: [] }), groups()], [["You are no longer in the group Late tea."], ["31", "32"]]);

// ---- the server that comes ahead of READY, which then has only its name
const ahead = more => flux("INITIAL_GUILD", lantern(more));
const rest = () => [{ id: "10", properties: { name: "Lantern" }, data_mode: "partial", channels: [], threads: [] }, library()];
ahead({ channels: [text("11"), text("19")] });
check("ahead: it stays with its channels, one that was deleted goes", [await signIn(rest()), servers(), rooms("10")], [[], ["10", "20"], ["11", "19"]]);
ahead();
check("also when READY doesn't name it", [await signIn([library()]), servers(), rooms("10")], [[], ["10", "20"], ["11", "12", "13"]]);
ahead();
flux("INITIAL_GUILD", library());
check("nor when more than one came", [await signIn([]), servers(), rooms("20")], [[], ["10", "20"], ["21"]]);
ahead();
check("another one that is gone goes nevertheless", [await signIn([rest()[0]]), servers()], [["You are no longer in the server Moth Library."], ["10"]]);

// ---- who is online
await signIn();
const status = () => ["1", "2", "3", "4"].map(PresenceStore.getStatus);
for (const id of ["1", "3", "4"]) flux("PRESENCE_UPDATE", { guild_id: "10", ...online(id, "idle"), user: { id } });
check("(they are online)", status(), ["idle", "online", "idle", "idle"]);
let told = 0;
PresenceStore.addChangeListener(() => { told++; });
pass(1000); told = 0;
ready([lantern(), library()]);
check("until the new list is there they stay as they were", status(), ["idle", "online", "idle", "idle"]);
flux("PRESENCE_UPDATE", { guild_id: "10", ...online("4", "dnd"), user: { id: "4" } });
supplemental([]);
check("who isn't in it is offline, but not somebody heard of since, nor you", status(), ["idle", "offline", "offline", "dnd"]);
check("... on every device", PresenceStore.getClientStatus("2"), {});
pass(1000);
check("and the plugins hear of it", told, 1);
await signIn(undefined, {}, [online("2")]);
flux("READY", { user: ME, session_id: "s", users: [], guilds: [lantern(), library()], private_channels: [DM, GROUP], relationships: [] });
flux("READY_SUPPLEMENTAL", { guilds: [] });
check("a list that doesn't say who is online changes nobody", PresenceStore.getStatus("2"), "online");

// ---- a member list names who is online with each member: the presence store has that, the member not a second time
{
    const listed = { user: OTHER, roles: ["17"], nick: "Cara", presence: { ...online("3", "dnd"), activities: [{ type: 0, name: "Moth Hunt" }] } };
    const list = { guild_id: "10", ops: [{ op: "SYNC", items: [{ group: { id: "online" } }, { member: listed }] }] };
    const seen = [];
    FluxDispatcher.subscribe("GUILD_MEMBER_LIST_UPDATE", e => { seen.push(e.ops[0].items[1].member.presence.activities[0].name); });
    flux("GUILD_MEMBER_LIST_UPDATE", list);
    const member = GuildMemberStore.getMember("10", "3");
    check("online, with what they do", [PresenceStore.getStatus("3"), PresenceStore.getActivities("3").map(a => a.name), PresenceStore.getClientStatus("3")], ["dnd", ["Moth Hunt"], { desktop: "dnd" }]);
    check("the member is all there without it", [member.nick, member.roles, member.user === UserStore.getUser("3"), "presence" in member], ["Cara", ["17"], true, false]);
    check("a plugin's handler gets the list as Discord sent it", seen, ["Moth Hunt"]);
}

// ---- people. The open server's and those Cinder may be asked about stay (stores_bounds_test.mjs has them all).
await signIn();
C.setSelected("11", "10");
for (let i = 1000; i < 1800; i++) flux("GUILD_MEMBER_UPDATE", { guild_id: "20", user: user(String(i)), roles: [] });
flux("GUILD_MEMBER_UPDATE", { guild_id: "10", user: user("2000"), roles: [] });
say("11", "503", user("2001"));
const people = () => Object.keys(UserStore.getUsers()).length;
pass(5000);
ok("nobody goes while the connection lasts", people() >= 800, String(people()));
ready([lantern(), library()]);
pass(5000);
ok("nor before all the lists are there", people() >= 800, String(people()));
supplemental([online("2")]);
flux("GUILD_MEMBER_UPDATE", { guild_id: "20", user: user("1500"), roles: [] });
pass(5000);
check("then only who was heard of since, and who is needed, is left", [people() < 20, ["1000", "1799"].map(id => UserStore.getUser(id)), GuildMemberStore.isMember("20", "1000"), ["1", "2", "1500", "2000", "2001"].map(id => !!UserStore.getUser(id))],
    [true, [undefined, undefined], false, [true, true, true, true, true]]);

// ---- another account
ahead({ channels: [text("11"), text("12")] });
await signIn(rest(), { user: user("9", "erin") });
check("another account's own server ahead of READY stays through the switch", [UserStore.getCurrentUser().username, servers(), rooms("10"), Object.keys(GuildStore.getRoles("10"))], ["erin", ["10", "20"], ["11", "12"], ["10", "17"]]);

const identify = () => C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
identify();
ahead({ channels: [text("19")] });
await signIn([library()], { user: user("8", "ria") });
check("a new login can omit its own initial server", [servers(), rooms("10")], [["10", "20"], ["19"]]);

identify();
ahead({ channels: [text("18")] });
identify();
await signIn([library()], { user: user("7", "lee") });
check("nothing carries over from an abandoned login", servers(), ["20"]);

ahead({ channels: [text("17")] });
await signIn([library()], { user: user("6", "pat") });
check("without a sign-in boundary an unlisted server is not carried across accounts", servers(), ["20"]);

identify();
ahead();
flux("GUILD_DELETE", { id: "10" });
await signIn([library()], { user: user("5", "kim") });
check("a server removed before READY stays gone", servers(), ["20"]);
done();
