// Node test: TypingTweaks' "A, B, and N others are typing..." text, through the real cinder.js and
// stores: as Vencord, blocked and ignored users are left out and each name has its avatar. Run: node runtime/test/typingtweaks_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let editing = true, images = false, realMarks = false;
// The shape of a real mark (core/inline_icons.cpp, in_text; its length is checked in typing_runs_test.cpp).
const realMark = id => "\u2007" + (String.fromCodePoint(0xE0100 + +id.slice(-2)) + "\u200c").repeat(17) + "\u2003";
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => name !== "EditUsers" || editing, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    imageMarker: (src, w, h, r, inText) => {
        const id = images && inText && src.match(/avatars\/(\w+)/)?.[1];
        return !id ? "" : realMarks ? realMark(id) : `[${id}]`;
    },
});
const [{ default: Plugin }] = await bundle(["plugins/typingTweaks", "plugins/editUsers/index.tsx"]);
C.sync();

const gateway = (type, d) => {
    const frame = JSON.stringify({ op: 0, t: type, d });
    const r = C.intercept(type, frame);
    C.flux(type, r && r !== "DROP" ? r : frame);
};

// Me ("1") in g1/c1 with the others: 7 blocked, 8 ignored.
const users = ["2", "3", "4", "5", "6", "7", "8", "10"].map(id => ({ id, username: "u" + id, avatar: "a" + id }));
gateway("READY", {
    user: { id: "1", username: "me" }, users,
    guilds: [{ id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: "3072" }, { id: "r1", color: 0xabcdef, position: 1 }], channels: [{ id: "c1", type: 0 }] }],
    merged_members: [[{ user_id: "1", roles: [] }, { user_id: "2", roles: ["r1"] }]],
    relationships: [{ id: "7", type: 2 }, { id: "8", type: 1, user_ignored: true }],
});
C.setSelected("c1", "g1");
const typing = id => gateway("TYPING_START", { channel_id: "c1", guild_id: "g1", user_id: id, timestamp: 1 });

for (const id of ["2", "3", "4"]) typing(id);
check("three typing: Phoenix's own text", Plugin.typingSeveralText(), "");
typing("7"); typing("8");
check("blocked and ignored don't count", Plugin.typingSeveralText(), "");
typing("5");
check("four (not counting blocked/ignored)", Plugin.typingSeveralText(), "u2, u3, and 2 others are typing...");
images = true;
check("four, where pictures can be drawn: each name has its avatar", C.typingSeveral(), "[2]u2, [3]u3, and 2 others are typing...");
check("a single name", C.typingDecorate("u4"), "[4]u4");
Plugin.settings.store.showAvatars = false;
check("avatars off", [C.typingSeveral(), C.typingDecorate("u4")], ["u2, u3, and 2 others are typing...", ""]);

Plugin.settings.store.showAvatars = true;
// Two names and the rest, so that nobody is counted twice; you, blocked and ignored people never count.
typing("1");
check("you among them: still four", C.typingSeveral(), "[2]u2, [3]u3, and 2 others are typing...");
typing("6");
check("five", C.typingSeveral(), "[2]u2, [3]u3, and 3 others are typing...");
typing("10");
check("six", C.typingSeveral(), "[2]u2, [3]u3, and 4 others are typing...");
images = false;
check("six, no pictures", C.typingSeveral(), "u2, u3, and 4 others are typing...");

// Whose name is whose, for the colours: known from the text's making, never read from it.
const people = [["11", "Ada, Jr"], ["12", "Bob"], ["13", "Ada"], ["14", "Eve"], ["15", "Bob"], ["16", "Bob, and 3 others"], ["17", "Zoë"]];
const big = id => "1000000000000000" + id;   // as real ids: typing users stay in the order they started
const roles = { 12: ["blue"], 13: ["red"], 16: ["red"], 17: ["blue"] };
gateway("GUILD_CREATE", {
    id: "g2", owner_id: "9", roles: [{ id: "g2", permissions: "3072" }, { id: "blue", color: 0x0000ff, position: 1 }, { id: "red", color: 0xff0000, position: 2 }],
    channels: [{ id: "c2", type: 0 }, { id: "c3", type: 0 }, { id: "c4", type: 0 }, { id: "c5", type: 0 }, { id: "c6", type: 0 }, { id: "c7", type: 0 }],
    members: people.map(([id, nick]) => ({ user: { id: big(id), username: "p" + id, avatar: "a" + id }, nick, roles: roles[id] ?? [] })),
});
const names = (channel, ...ids) => {
    C.setSelected(channel, "g2");
    for (const id of ids) gateway("TYPING_START", { channel_id: channel, guild_id: "g2", user_id: big(id), timestamp: 1 });
    return C.typingSeveralNames(C.typingSeveral());
};
check("a comma in a name: Bob is blue, Ada, Jr has no colour", names("c2", "11", "12", "13", "14"), "7,-1,3,255");
check("two of the same name: each their own", names("c3", "15", "12", "13", "14"), "3,-1,3,255");
check("one of them by the name alone: not clear, no colour", Plugin.userColor("typing", { name: "Bob" }), undefined);
check("a name alone that is in another name", [Plugin.userColor("typing", { name: "Ada" }), Plugin.userColor("typing", { name: "Ada, Jr" })], ["#ff0000", undefined]);
check("a name with an end of its own", names("c4", "16", "17", "13", "14"), "17,16711680,4,255");
check("the same text for the other Bob as well: not clear", names("c5", "12", "15", "13", "14"), "");
check("a text nobody made", C.typingSeveralNames("Ada, Bob, and 2 others are typing..."), "");
images = true;
realMarks = true;
const lengths = names("c6", "13", "12", "11", "14");
check("avatars count as part of the name: 125 bytes, then the name", lengths, "128,16711680,128,255");
{   // The lengths cut the text as Discord gets it, in UTF-8.
    const text = Buffer.from(C.typingSeveral(), "utf8"), [a, , b] = lengths.split(",").map(Number);
    check("and they cut out the two names", [text.subarray(0, a), text.subarray(a, a + 2), text.subarray(a + 2, a + 2 + b), text.subarray(a + 2 + b)].map(x => x.toString("utf8")),
        [realMark(big("13")) + "Ada", ", ", realMark(big("12")) + "Bob", ", and 2 others are typing..."]);
}
realMarks = false;
images = false;
// A typing event can arrive before that user's profile, or with only an id.
gateway("CHANNEL_CREATE", { id: "c8", type: 0, guild_id: "g2" });
names("c8", "98", "17", "13", "14");
check("three known names and one missing profile: leave Phoenix's line alone", C.typingSeveral(), "");
const late = user => gateway("TYPING_START", { channel_id: "c8", guild_id: "g2", user_id: big("98"), timestamp: 2, member: { user, roles: [] } });
late({ id: big("98") });
check("an id without a display name still does not count", C.typingSeveral(), "");
names("c8", "11");
check("use the first two known names and count only known people", C.typingSeveral(), "Zoë, Ada, and 2 others are typing...");
images = true;
check("the avatar follows the known name", C.typingSeveral(), `[${big("17")}]Zoë, [${big("13")}]Ada, and 2 others are typing...`);
images = false;
late({ id: big("98"), username: "late", global_name: "Mira" });
check("show the late name in its original place once available", C.typingSeveral(), "Mira, Zoë, and 3 others are typing...");
Plugin.settings.store.showRoleColors = false;
check("role colours off", names("c7", "13", "12", "11", "14"), "");
Plugin.settings.store.showRoleColors = true;
C.setSelected("c1", "g1");

const avatar = "\u2007" + "\u{E0100}\u200c".repeat(17) + "\u2003";
check("role colour with avatar", Plugin.userColor("typing", { name: avatar + "u2" }), "#abcdef");
check("incomplete avatar left alone", Plugin.userColor("typing", { name: avatar.slice(0, -1) + "u2" }), undefined);
// It colours names, but no role headers, so Cinder asks about none (rolecolors_test.mjs has the rest).
check("no role headers", C.userColorTexts(), '{"headers":[]}');

// A color picked for somebody in EditUsers, by Vencord's rule: a role's color stays unless that is ticked.
const one = name => Plugin.userColor("typing", { name });
check("nothing edited: no color without a role's", one("u3"), undefined);
stored.set("EditUsers.users", JSON.stringify({ 2: { usernameColor: "00ff00" }, 3: { usernameColor: "ff8800" } }));
check("edited: for who has no role color", [one("u2"), one("u3"), one("u4")], ["#abcdef", "#ff8800", undefined]);
stored.set("EditUsers.users", JSON.stringify({ 2: { usernameColor: "00ff00", flags: 64 } }));
check("... over the role's when ticked", one("u2"), "#00ff00");
check("... also among several", JSON.stringify(Plugin.typingSeveralNames(Plugin.typingSeveralText())?.map(n => n.color)), '["#00ff00",null]');
gateway("CHANNEL_CREATE", { id: "dm1", type: 3, recipients: users.slice(0, 4) });
C.setSelected("dm1", "");
for (const id of ["2", "3"]) gateway("TYPING_START", { channel_id: "dm1", user_id: id, timestamp: 1 });
check("in a group DM", [one("u2"), one("u3")], ["#00ff00", undefined]);
C.setSelected("c1", "g1");
editing = false; C.sync();
check("EditUsers off: the role's", one("u2"), "#abcdef");
done();
