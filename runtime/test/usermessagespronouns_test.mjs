// Message headers must use the profile for that message, including in another pane.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const prefs = {};
let changed = 0;
const C = bootCinder({
    decorationsChanged: () => { changed++; },
    pluginEnabled: () => true, now: () => 1000,
    settingGet: (plugin, key) => plugin === "UserMessagesPronouns" ? JSON.stringify(prefs[key]) : key === "welcomeSeen" ? "true" : undefined,
});
const { default: plugin } = await bundle("plugins/userMessagesPronouns/index.ts", { imports: BOOT_IMPORTS });
C.sync();
ok("UserMessagesPronouns started", plugin.started);
const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id }, guilds: ["10", "20"].map(id => ({ id, name: "test", channels: [{ id: id + "1", type: 0 }] })),
    private_channels: [{ id: "33", type: 1, recipient_ids: ["2"] }],
} }));
const show = (channel_id, id = "2", fields = {}) => C.messageDecoration(JSON.stringify({ id: "55", channel_id, author: { id }, ...fields }));
function profile(id, guild_id, pronouns, status = 200) {
    C.http("res:GET /users/:id/profile", "/users/" + id + "/profile", status, JSON.stringify({
        user: { id }, user_profile: { pronouns: "They/Them" }, guild_member_profile: { guild_id, pronouns },
    }));
}
ready("1");
C.openChannel("101");
check("no profile loaded", show("101"), "");
profile("2", "10", "She/Her");
profile("2", "20", "He/Him");
const across = () => ["101", "201", "33"].map(channel => show(channel));
const expected = ["she/her", "he/him", "they/them"];
check("only the message's own guild applies", across(), expected);
C.openChannel("33");
check("switching to a DM does not reassign any header", across(), expected);
check("an explicit guild is usable before its channel is cached", show("999", "2", { guild_id: "20" }), "he/him");
C.openChannel("101");
check("unknown channels use global pronouns", show("999"), "they/them");
check("a bot", show("101", "2", { author: { id: "2", bot: true } }), "");
check("a system user", show("101", "2", { author: { id: "2", system: true } }), "");
check("an AutoMod action", show("101", "2", { type: 24 }), "");
profile("2", "20", "not saved", 404);
check("failed lookup leaves the profile alone", show("201"), "he/him");
profile("2", "20", "");
check("an empty member field uses the global profile", show("201"), "they/them");
prefs.pronounsFormat = "CAPITALIZED";
check("preserve the supplied case", show("101"), "She/Her");
profile("1", "10", "He/They");
check("self by default", show("101", "1"), "He/They");
prefs.showSelf = false;
check("hide self", show("101", "1"), "");
prefs.showSelf = true;
C.http("res:PATCH /guilds/:id/profile/@me", "/guilds/10/profile/@me", 200, JSON.stringify({ pronouns: "He/Him" }));
check("own server edits stay in that server", show("101", "1"), "He/Him");
check("server edits do not change DMs", show("33", "1"), "They/Them");
C.http("res:PATCH /users/@me/profile", "/users/@me/profile", 200, JSON.stringify({ pronouns: "They/He" }));
check("global edit in a DM", show("33", "1"), "They/He");
check("global edit preserves the server override", show("101", "1"), "He/Him");
ready("1");
check("a reconnect retains loaded profiles", show("101"), "She/Her");
ready("3");
check("a different account starts without saved data", across(), ["", "", ""]);

// ---- answers that come after another account signed in
const SAVE = "PATCH /users/@me/profile", SAVE_PATH = "/users/@me/profile";
const asks = (route, path) => C.http("req:" + route, path, 0, "{}");
ready("1");
asks(SAVE, SAVE_PATH);
ready("3");
profile("3", "10", "");
check("the second account's own pronouns", show("33", "3"), "They/Them");
C.http("res:" + SAVE, SAVE_PATH, 200, JSON.stringify({ pronouns: "It/Its" }));
check("the first account's save, answered late, isn't the second one's", show("33", "3"), "They/Them");
asks(SAVE, SAVE_PATH);
C.http("res:" + SAVE, SAVE_PATH, 200, JSON.stringify({ pronouns: "She/They" }));
check("the second one's own save counts", show("33", "3"), "She/They");
asks("GET /users/:id/profile", "/users/2/profile");
ready("1");
profile("2", "10", "She/Her");
check("a profile the other account asked for isn't kept", show("33"), "");

// ---- names that are on screen are drawn again when somebody's pronouns are new, and only then
const news = fn => { const before = changed; fn(); return changed - before; };
ready("4");
check("nobody has any: nothing to draw", news(() => C.http("res:GET /users/:id/profile", "/users/5/profile", 200, JSON.stringify({ user: { id: "5" }, user_profile: { pronouns: "" } }))), 0);
check("new ones, also a server's", news(() => profile("2", "10", "She/Her")), 2);
check("the same again", news(() => profile("2", "10", "She/Her")), 0);
check("others in a server", news(() => profile("2", "10", "It/Its")), 1);
profile("4", "10", "");
check("your own, saved", news(() => C.http("res:PATCH /users/@me/profile", "/users/@me/profile", 200, JSON.stringify({ pronouns: "He/Him" }))), 1);

done();
