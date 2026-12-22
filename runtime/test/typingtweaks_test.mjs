// Node test: TypingTweaks' "A, B, and N others are typing..." text, through the real cinder.js and
// stores: as Vencord, blocked and ignored users are left out and each name has its avatar. Run: node runtime/test/typingtweaks_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let images = false;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    imageMarker: (src, w, h, r, inText) => images && inText ? `[${src.match(/avatars\/(\w+)/)?.[1]}]` : "",
});
const { default: Plugin } = await bundle("plugins/typingTweaks");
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

const avatar = "\u2007" + "\u{E0100}\u200c".repeat(17) + "\u2003";
check("role colour with avatar", Plugin.userColor("typing", { name: avatar + "u2" }), "#abcdef");
check("incomplete avatar left alone", Plugin.userColor("typing", { name: avatar.slice(0, -1) + "u2" }), undefined);
// The native side skips every painted text while no plugin colours names (ui/role_colors.cpp).
check("a plugin colours names", C.hasUserColor(), "true");
Plugin.started = false;
check("none does once it is off", C.hasUserColor(), "false");
done();
