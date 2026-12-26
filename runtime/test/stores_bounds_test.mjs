// Node test: what cinder/stores forgets when a lot has gone by (messages, people, a server you left), and above all
// what it must not: the open channel, the open server's members, friends, DMs, who wrote a message that is kept.
// The memory it takes is measured in QuickJS by test/stores_memory_test.sh.
// Run: node runtime/test/stores_bounds_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1000;
const C = bootCinder({ now: () => clock, pluginEnabled: () => false });
const S = await bundle("cinder/stores");
const { MessageStore, UserStore, GuildMemberStore, PresenceStore, ChannelStore, GuildStore, ReadStateStore } = S;
const pass = ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); } };

let next = 1_000_000_000_000n;
const id = () => String(next += 4194304n);
const user = (n, extra) => ({ id: `1${String(n).padStart(17, "0")}`, username: `user${n}`, discriminator: "0", ...extra });
const uid = n => user(n).id;
const message = (channel_id, author, extra) => ({ id: id(), channel_id, content: "x", author, mentions: [], ...extra });
const say = (...a) => { const m = message(...a); C.storeFeed("MESSAGE_CREATE", m); return m.id; };
const size = channel => MessageStore.getMessages(channel).length;

const ME = user(1, { username: "alice" }), FRIEND = user(2), BLOCKED = user(3), DM = user(4), IN_VOICE = user(5), AUTHOR = user(6), MENTIONED = user(7), TYPING = user(8), OWNER = user(9);
C.storeFeed("READY", {
    user: ME, session_id: "s",
    guilds: [{ id: "g1", name: "one", owner_id: OWNER.id, channels: [{ id: "c1", type: 0 }] }, { id: "g2", name: "two", channels: [{ id: "c2", type: 0 }, { id: "c3", type: 0 }] }],
    merged_members: [[{ user_id: ME.id, roles: ["r"] }], [{ user_id: ME.id, roles: [] }]],
    users: [FRIEND, BLOCKED, DM], relationships: [{ id: FRIEND.id, type: 1 }, { id: BLOCKED.id, type: 2 }],
    private_channels: [{ id: "dm", type: 1, recipient_ids: [DM.id] }],
    read_state: { entries: [{ id: "c2", last_message_id: "5" }] },
});

// ---- messages
C.paneChannel("c1");
const first = say("c1", AUTHOR);
for (let c = 0; c < 400; c++) say(`other${c}`, AUTHOR);
ok("the open channel stays, however many others get messages", !!MessageStore.getMessage("c1", first));
ok("300 channels at most", MessageStore.getMessages("other0").length === 0 && MessageStore.getMessages("other399").length === 1);
say("other150", AUTHOR);
for (let c = 400; c < 600; c++) say(`other${c}`, AUTHOR);
ok("a channel that is written in stays longer than one that isn't", size("other150") === 2 && size("other151") === 0);

// scrolled up: a page of history that is older than everything there
C.paneChannel("c2");
const page = (from, n) => Array.from({ length: n }, (_, i) => ({ ...message("c2", AUTHOR), id: String(from - i) }));
for (let i = 0; i < 150; i++) say("c2", AUTHOR);
ok("the open channel has more than the newest 100", size("c2") === 150);
C.storeMessages(page(900_000, 50));
ok("an older page stays while its channel is open", !!MessageStore.getMessage("c2", "900000") && !!MessageStore.getMessage("c2", "899951"));
for (let i = 0; i < 12; i++) C.storeMessages(page(800_000 - i * 50, 50));
check("the open channel has 500 at most", size("c2"), 500);
const newest = MessageStore.getMessages("c2").last().id;
C.paneChannel("c1");
check("when it is left, the newest 100 stay", [size("c2"), MessageStore.getMessages("c2").last().id === newest, BigInt(MessageStore.getMessages("c2").first().id) > 900000n], [100, true, true]);
for (let i = 0; i < 130; i++) say("c3", AUTHOR);
check("a channel that isn't open has 100", size("c3"), 100);
{
    // Plugins get a channel's messages oldest first, whatever came when. The open channel's are asked for once a second, so they
    // are put in order only when one came or went.
    const ids = () => MessageStore.getMessages("c2").toArray().map(m => m.id), sorted = list => [...list].sort((a, b) => Number(BigInt(a) - BigInt(b)));
    let sorts = 0;
    const sort = Array.prototype.sort;
    Array.prototype.sort = function (...a) { sorts++; return sort.apply(this, a); };
    ids();
    sorts = 0;
    for (let i = 0; i < 10; i++) ids();
    C.storeFeed("MESSAGE_UPDATE", { id: ids()[3], channel_id: "c2", content: "changed", author: AUTHOR });
    const changed = MessageStore.getMessages("c2").toArray()[3].content;
    Array.prototype.sort = sort;
    check("asked for again and again, they aren't sorted again, and one that changed is the changed one", [sorts, changed], [0, "changed"]);
    MessageStore.getMessages("c2").toArray().reverse().length = 5;
    const before = ids();
    check("what a plugin does with its list is its own", [before.length, before.join() === sorted(before).join()], [100, true]);
    C.paneChannel("c2");
    const late = say("c2", AUTHOR);
    check("a new message is the last", ids().at(-1), late);
    C.storeMessages(page(700_000, 3));
    check("an older page comes first", ids().slice(0, 3), ["699998", "699999", "700000"]);
    C.paneChannel("c1");
    check("those that are dropped are gone from it", [size("c2"), ids().at(-1), ids().includes("700000")], [100, late, false]);
}
for (let c = 0; c < 120; c++) for (let i = 0; i < 100; i++) say(`busy${c}`, AUTHOR);
const count = () => Number(/(\d+) messages/.exec(C.storeSizes())[1]);
ok("10,000 messages at most", count() <= 10_000 && count() > 9_000, C.storeSizes());
{
    let n = 0;
    for (const c of ["c1", "c2", "c3", ...Array.from({ length: 600 }, (_, i) => `other${i}`), ...Array.from({ length: 120 }, (_, i) => `busy${i}`)]) n += size(c);
    check("they are counted right", count(), n);
}

// ---- people
const kept = say("c1", user(6), { mentions: [MENTIONED] });
C.storeFeed("VOICE_STATE_UPDATE", { guild_id: "g2", user_id: IN_VOICE.id, channel_id: "v", member: { user: IN_VOICE, roles: [] } });
const members = (guild, from, n) => { for (let i = from; i < from + n; i++) C.storeFeed("GUILD_MEMBER_UPDATE", { guild_id: guild, user: user(i), roles: [] }); };
C.storeFeed("GUILD_MEMBER_UPDATE", { guild_id: "g2", user: FRIEND, roles: ["r"] });
members("g1", 1000, 3000);       // the open server's
members("g2", 10_000, 17_000);   // and one that isn't open
for (let i = 0; i < 200; i++) C.storeFeed("PRESENCE_UPDATE", { user: { id: uid(10_000 + i) }, status: "online", client_status: {}, activities: [] });
pass(1500);
ok("nobody is forgotten below the limit", !!UserStore.getUser(uid(10_000)) && GuildMemberStore.getMembers("g2").length === 17_003);
C.storeFeed("GUILD_MEMBER_UPDATE", { guild_id: "g2", user: user(10_050), nick: "again", roles: [] });
members("g2", 30_000, 4000);
C.storeFeed("TYPING_START", { channel_id: "c3", user_id: TYPING.id, member: { user: TYPING, roles: [] }, guild_id: "g2" });
pass(4000);
const left = Object.keys(UserStore.getUsers()).length;
ok("above it the first heard of go", left <= 22_000 && left >= 20_000 && !UserStore.getUser(uid(10_000)), String(left));
ok("from every store", !GuildMemberStore.isMember("g2", uid(10_000)) && PresenceStore.getStatus(uid(10_000)) === "offline");
ok("not somebody heard of again since", UserStore.getUser(uid(10_050))?.username === "user10050" && GuildMemberStore.getNick("g2", uid(10_050)) === "again");
ok("nor the newest", !!UserStore.getUser(uid(33_999)));
check("you stay, in every server", [UserStore.getCurrentUser().username, UserStore.getUser(ME.id)?.id, GuildMemberStore.isMember("g1", ME.id), GuildMemberStore.isMember("g2", ME.id)], ["alice", ME.id, true, true]);
for (const [who, u] of Object.entries({ "a friend": FRIEND, "somebody blocked": BLOCKED, "a DM's recipient": DM, "somebody in voice": IN_VOICE, "the author of a kept message": AUTHOR, "somebody it mentions": MENTIONED, "somebody typing": TYPING }))
    ok(`${who} stays`, !!UserStore.getUser(u.id));
ok("a friend's membership stays", GuildMemberStore.getMember("g2", FRIEND.id)?.roles[0] === "r");
ok("(the message is there)", !!MessageStore.getMessage("c1", kept));
check("the open server's members all stay", GuildMemberStore.getMembers("g1").filter(m => Number(m.userId.slice(1)) >= 1000).length, 3000);

// The open server alone has more people than the limit: they all stay, and nobody looks again for every new one.
C.setSelected("c2", "g2");
members("g2", 100_000, 25_000);
pass(30_000);
ok("an open server larger than the limit stays whole", GuildMemberStore.isMember("g2", uid(100_000)) && GuildMemberStore.isMember("g2", uid(124_999)));
C.setSelected("c1", "g1");
members("g1", 200_000, 10);
pass(30_000);
ok("until another is open", Object.keys(UserStore.getUsers()).length <= 22_000 && GuildMemberStore.isMember("g1", uid(1000)));

// ---- a server you left
C.storeFeed("GUILD_DELETE", { id: "g2", unavailable: true });
ok("a server that is down keeps what it has", !!ChannelStore.getChannel("c3") && !!GuildStore.getGuild("g2") && GuildMemberStore.isMember("g2", ME.id));
say("c3", AUTHOR);
C.storeFeed("GUILD_DELETE", { id: "g2" });
check("one you left goes with its channels, members and messages",
    [GuildStore.getGuild("g2"), ChannelStore.getChannel("c2"), ChannelStore.getChannel("c3"), GuildMemberStore.getMembers("g2").length, size("c2"), size("c3"), ReadStateStore.lastMessageId("c3")],
    [undefined, undefined, undefined, 0, 0, 0, undefined]);
ok("and no other", !!ChannelStore.getChannel("c1") && size("c1") > 0 && GuildMemberStore.isMember("g1", ME.id));

// ---- one function for all objects of a kind, also on a copy
{
    const a = UserStore.getUser(FRIEND.id), b = UserStore.getUser(DM.id);
    ok("users share their functions", a.getAvatarURL === b.getAvatarURL && a.isBot === b.isBot);
    const copy = { ...a, bot: true, avatar: "a_1" };
    check("a copy's functions answer for the copy", [copy.isBot(), a.isBot(), copy.getAvatarURL().includes(".gif"), a.getAvatarURL(undefined, 64).includes("embed")], [true, false, true, true]);
    const dm = ChannelStore.getChannel("dm");
    check("channels'", [dm.isDM(), dm.isPrivate(), dm.isThread(), dm.getRecipientId(), dm.rawRecipients.map(u => u.username)], [true, true, false, DM.id, ["user4"]]);
    ok("a member's user is the user", GuildMemberStore.getMember("g1", uid(1000)).user === UserStore.getUser(uid(1000)));
}
done();
