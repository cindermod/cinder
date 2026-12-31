// Exercise the nickname precedence shared by message headers and unnamed groups.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const prefs = {}, navigated = [];
const C = bootCinder({
    pluginEnabled: () => true, now: () => 1000, navigate: path => { navigated.push(path); return true; },
    settingGet: (plugin, key) => plugin === "ShowMeYourName" ? JSON.stringify(prefs[key]) : key === "welcomeSeen" ? "true" : undefined,
});
const [{ default: names }, { default: groups }] = await bundle([
    "plugins/showMeYourName/index.ts", "plugins/mutualGroupDMs/index.tsx",
], { imports: BOOT_IMPORTS });
C.sync();
ok("both plugins started", names.started && groups.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const author = { id: "2", username: "leaf", global_name: "Maple" };
const friend = { id: "3", username: "pine", global_name: "Pine Tree" };
flux("READY", {
    user: { id: "1", username: "me" },
    guilds: [{ id: "10", name: "test", channels: [{ id: "100", type: 0 }] }],
    relationships: [{ user_id: "2", type: 1, nickname: "Friend" }],
    private_channels: [
        { id: "21", type: 1, recipients: [author] },
        { id: "22", type: 3, name: "Picnic", recipient_ids: ["2", "4"] },
        { id: "23", type: 3, recipients: [author, friend] },
        { id: "24", type: 3, name: "Other group", recipient_ids: ["4", "5"] },
    ],
});
const header = (channel_id, shown, fields = {}) =>
    C.messageAuthorName(JSON.stringify({ id: "31", channel_id, author, ...fields }), shown) || shown;
const labels = (id, fields = {}) => {
    const menus = JSON.parse(C.messageMenus(JSON.stringify({ id: "32", channel_id: "100", author: { id, ...fields } })));
    return menus.find(menu => menu.plugin === "MutualGroupDMs")?.add.map(row => row.label).sort() ?? [];
};

check("a server nickname resolved for a history row", header("100", "Oak"), "leaf (Oak)");
check("a current member nick takes priority", header("100", "Oak", { member: { nick: "Birch" } }), "leaf (Birch)");
check("a DM uses the local friend nickname", header("21", "Maple"), "leaf (Friend)");
check("a server with no nick uses the display name", header("100", "Maple"), "leaf (Maple)");
prefs.friendNicknames = "always";
check("prefer a friend nickname in a server", header("100", "Oak"), "leaf (Friend)");
prefs.friendNicknames = "fallback";
check("fallback keeps a server nick", header("100", "Oak"), "leaf (Oak)");
check("fallback applies without a server nickname", header("100", "Maple"), "leaf (Friend)");
prefs.mode = "nick-user";
prefs.displayNames = true;
check("display name second", header("100", "Oak"), "Oak (Maple)");
prefs.mode = "user";
check("display name only", header("100", "Oak"), "Maple");
prefs.mode = "nick";
check("nickname only", header("21", "Maple"), "Friend");
prefs.mode = "user-nick";
check("leave bot headers alone", header("100", "Bot", { author: { ...author, bot: true } }), "Bot");
check("leave webhooks alone", header("100", "Webhook", { webhook_id: "5" }), "Webhook");
const answered = (shown, fields = {}) =>
    C.messageReplyName(JSON.stringify({ id: "31", channel_id: "100", author, ...fields }), shown, JSON.stringify({ id: "33" }), "ReplyTimestamp") || shown;
check("the name above a reply stays", answered("Oak"), "Oak");
prefs.inReplies = true;
const before = { displayNames: prefs.displayNames, friendNicknames: prefs.friendNicknames };
prefs.displayNames = false;
prefs.friendNicknames = "dms";
check("In Replies: as above a message", [answered("Oak"), answered("@Oak")], ["leaf (Oak)", "@leaf (Oak)"]);
check("... not for a bot or a webhook", [answered("Bot", { author: { ...author, bot: true } }), answered("Hook", { webhook_id: "5" })], ["Bot", "Hook"]);
flux("MESSAGE_CREATE", { id: "40", channel_id: "21", author, content: "hi" });
check("... with the message known by its ID alone", C.messageReplyName(JSON.stringify({ id: "40", author: { id: "2" } }), "Maple", JSON.stringify({ id: "41" })), "leaf (Friend)");
Object.assign(prefs, before, { inReplies: false });
check("ordinary DMs are not counted as groups", labels("2"), [
    "2 Mutual Groups: Friend, Pine Tree (3 Members)", "2 Mutual Groups: Picnic (3 Members)",
]);
check("one shared group", labels("3"), ["1 Mutual Group: Friend, Pine Tree (3 Members)"]);
check("no shared groups", labels("6"), ["No Mutual Groups"]);
const rows = id => JSON.parse(C.messageMenus(JSON.stringify({ id: "32", channel_id: "100", author: { id } }))).find(menu => menu.plugin === "MutualGroupDMs").add;
const userRows = id => JSON.parse(C.navMenu("user-context", id, "10")).filter(row => row.plugin === "MutualGroupDMs");
const picnic = list => list.find(row => row.label.includes("Picnic")).id;
C.menuAction("MutualGroupDMs", picnic(rows("2")));
check("a click opens the group", navigated.splice(0), ["/channels/@me/22"]);
check("the user menu lists the same groups", userRows("2").map(row => row.label).sort(), labels("2"));
C.menuAction("MutualGroupDMs", `user-context|${picnic(userRows("2"))}`);
check("... and opens them", navigated.splice(0), ["/channels/@me/22"]);
check("... with no row when there are none, or for me", [userRows("6"), userRows("1")], [[], []]);
check("hide my own row", labels("1"), []);
check("hide rows for bots", labels("2", { bot: true }), []);
flux("RELATIONSHIP_REMOVE", { user_id: "2" });
check("a removed nickname falls back to the display name", labels("3"), ["1 Mutual Group: Maple, Pine Tree (3 Members)"]);
check("the same display name is not repeated", header("100", "Maple"), "Maple");
const gone = rows("3")[0].id;
flux("CHANNEL_DELETE", { id: "23", type: 3 });
C.menuAction("MutualGroupDMs", gone);
check("a group deleted while the menu was open is not opened", navigated, []);
check("a deleted channel leaves the list", labels("2"), ["1 Mutual Group: Picnic (3 Members)"]);
flux("CHANNEL_UPDATE", { id: "22", type: 3, recipient_ids: ["4"] });
check("membership updates change the count", labels("2"), ["No Mutual Groups"]);
flux("CHANNEL_CREATE", { id: "50", type: 3, recipient_ids: ["52", "53"] });
check("missing recipients leave a readable row", labels("52"), ["1 Mutual Group: Unnamed Group (3 Members)"]);
flux("RELATIONSHIP_ADD", { user_id: "53", type: 1, nickname: "Cedar" });
check("a friend nickname is usable before its user arrives", labels("52"), ["1 Mutual Group: Cedar (3 Members)"]);

prefs.displayNames = false;
for (const mode of ["user", "user-nick", "nick-user", "nick"]) {
    prefs.mode = mode;
    for (const shown of ["l…", "l***", "l...", "••••"])
        check(mode + " keeps the supplied mask " + shown, header("100", shown, { member: { nick: "Birch" } }), shown);
}
prefs.mode = "user-nick";
check("a normal nickname ending in dots still works", header("100", "Birch..."), "leaf (Birch...)");
check("a normal short name still works", header("100", "L"), "leaf (L)");
done();
