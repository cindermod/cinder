// Node test: EditUsers. "Edit User" in the user's menu opens a window that saves a name and pronouns of
// your own. The name shows above messages and replies by Vencord's rules for nicknames, the pronouns
// in the profile Discord fetches. Run: node runtime/test/editusers_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map();
let now = 1000, enabled = true, redraws = 0;
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true,
    modalClose: key => { uiSlots.delete("modal:" + key); C.modalClosed(key); },
    requestRedraw: () => { redraws++; },
});
const [, { renderAll }] = await bundle(["plugins/editUsers/index.tsx", "cinder/ui"]);
C.sync();
const ready = user => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { session_id: "s", user, users: [{ id: "2", username: "alice", global_name: "Alice" }], guilds: [] } }));
const login = () => C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t", presence: { status: "online", activities: [] } } }));

const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const tick = () => { now += 300; C.tick?.(); renderAll(); };
const tree = () => { const slot = [...uiSlots].find(([k, v]) => k.startsWith("modal:") && v); return slot ? JSON.parse(slot[1]) : null; };
const click = label => { C.uiClick(nodes(tree()).filter(n => n.click && text(n).trim() === label).at(-1).click, 0); tick(); };
const type = (i, v) => { C.uiInput(nodes(tree()).filter(n => n.t === "input")[i].id, v); tick(); };
const open = (id, menu = "user-context") => {
    const item = JSON.parse(C.navMenu(menu, id, "")).find(i => i.label === "Edit User");
    C.menuAction(item.plugin, menu + "|" + item.id);
    tick();
};
const users = () => JSON.parse(stored.get("EditUsers.users") ?? "{}");
const save = (id, o) => stored.set("EditUsers.users", JSON.stringify({ [id]: o }));

// The name above a message of Alice's, "" where Discord's stays.
const author = { id: "2", username: "alice", global_name: "Alice" };
const above = (name, extra = {}) => C.messageAuthorName(JSON.stringify({ id: "9", channel_id: "7", author, ...extra }), name);
const reply = name => C.messageReplyName(JSON.stringify({ id: "9", channel_id: "7", author: { id: "2" } }), name, JSON.stringify({ id: "10" }));
const member = (name, id = "2") => C.rowName("5", "", id, name), dm = (name, channel = "7", id = "2") => C.rowName("", channel, id, name);
const profile = (id, body) => { const r = C.http("res:GET /users/:id/profile", `/users/${id}/profile`, 200, JSON.stringify(body)); return r ? JSON.parse(r) : body; };

// ---- Whose login it is isn't known yet ----
// Pronouns saved for 4, who logs in next: they must not get into the profile 4's editor starts from.
const pronounsOf = id => profile(id, { user: { id }, user_profile: { pronouns: "real" } }).user_profile.pronouns;
const saved = JSON.stringify({ 1: { pronouns: "saved" }, 2: { pronouns: "saved" }, 4: { pronouns: "saved" } });
stored.set("EditUsers.users", saved);
check("before the first READY: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
login();
check("a login is sent: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
ready({ id: "4", username: "other" });
check("READY: others' profiles have the saved pronouns, the own one doesn't", ["1", "2", "4"].map(pronounsOf), ["saved", "saved", "real"]);
login();
check("the next account's login is sent: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
ready({ id: "1", username: "me" });
check("READY of the next account", ["1", "2", "4"].map(pronounsOf), ["real", "saved", "saved"]);
C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
check("logged out: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
const toggle = () => { enabled = false; C.sync(); enabled = true; C.sync(); };
toggle();
check("... also when the plugin is turned on then", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
ready(undefined);
check("READY without a user: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
ready({ id: "1", username: "me" });
toggle();
check("turned on while logged in: the own profile is known", ["1", "2"].map(pronounsOf), ["real", "saved"]);
login(); toggle();
check("turned on after a login was sent: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
ready({ id: "1", username: "me" });
const resume = id => C.intercept("send:6", JSON.stringify({ op: 6, d: { token: "t", session_id: id, seq: 1 } }));
const resumed = () => C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }));
resume("s");
check("a resume is sent: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
resumed();
check("resumed: the account of that session", ["1", "2", "4"].map(pronounsOf), ["real", "saved", "saved"]);
resume("other"); resumed();
check("a session that isn't known is resumed: every profile stays", ["1", "2", "4"].map(pronounsOf), ["real", "real", "real"]);
ready({ id: "1", username: "me" });
stored.delete("EditUsers.users");

check("nobody is edited: Discord's names", [above("Alice"), above("Nick"), reply("Alice")], ["", "", ""]);

// ---- The window ----
open("2");
ok("the menu opens the window for that user", text(tree()).includes("Edit User alice"));
type(0, "  Ally ");
type(2, "she/her");
click("Save");
check("saved, without the spaces around it", users(), { 2: { username: "Ally", usernameColor: "", pronouns: "she/her", flags: 0 } });
check("the window closes and Discord is drawn again", [tree(), redraws > 0], [null, true]);
check("the name above messages and replies", [above("Alice"), above("Nick"), reply("Alice")], ["Ally", "Ally", "Ally"]);
for (const c of [{ id: "7", type: 1, recipients: [{ id: "2", username: "alice", global_name: "Alice" }] }, { id: "8", type: 3, name: "Alice", recipients: [{ id: "2", username: "alice" }, { id: "3", username: "bob" }] }])
    C.flux("CHANNEL_CREATE", JSON.stringify({ op: 0, t: "CHANNEL_CREATE", d: c }));
check("the name in the member list and the DM list, there also with the user not given", [member("Alice"), member("Nick"), dm("Alice"), dm("Alice", "7", "")], ["Ally", "Ally", "Ally", "Ally"]);
check("... not somebody else's, a group's, or that of a channel that isn't known", [member("Bob", "3"), dm("Alice", "8"), dm("Alice", "8", ""), dm("Alice", "99", "")], ["", "", "", ""]);
check("somebody else keeps theirs", above("Bob", { author: { id: "3", username: "bob" } }), "");
check("a webhook with that id too", above("Hook", { webhook_id: "2" }), "");

// ---- Pronouns ----
const body = { user: { id: "2" }, user_profile: { pronouns: "", bio: "hi" }, guild_member_profile: { guild_id: "5", pronouns: "x", bio: "" } };
check("the pronouns are in both profiles, the rest stays", profile("2", body),
    { user: { id: "2" }, user_profile: { pronouns: "she/her", bio: "hi" }, guild_member_profile: { guild_id: "5", pronouns: "she/her", bio: "" } });
check("another user's profile stays", profile("3", { user: { id: "3" }, user_profile: { pronouns: "a" } }).user_profile.pronouns, "a");
stored.set("EditUsers.users", JSON.stringify({ 1: { pronouns: "mine" } }));
check("your own profile stays: the profile editor starts from it", profile("1", { user: { id: "1" }, user_profile: { pronouns: "b" } }).user_profile.pronouns, "b");

// ---- Vencord's rules for nicknames (flags: 1 prefer server nicknames, 2 hide them) ----
save("2", { username: "Ally", flags: 1 });
check("prefer server nicknames: a nickname stays, else the override", [above("Nick"), above("Alice"), reply("Nick"), reply("Alice")], ["", "Ally", "", "Ally"]);
check("... in the lists too", [member("Nick"), member("Alice")], ["", "Ally"]);
save("2", { username: "", flags: 2 });
check("hide server nicknames: the display name", [above("Nick"), above("Alice"), reply("Nick")], ["Alice", "", "Alice"]);
save("2", { username: "Ally", flags: 3 });
check("hidden, with an override: the override", above("Nick"), "Ally");

// ---- The name's colour ----
const RED = String(0xff0000);
const colorAbove = (colored = "") => C.authorColor(JSON.stringify({ id: "9", channel_id: "7", author }), "Alice", colored);
const colorInList = (colored = "", id = "2") => C.rowColor("5", id, "Alice", colored);
check("no colour: Discord's", [colorAbove(), colorInList()], ["", ""]);
open("2");
type(1, "reddish");
ok("what isn't a colour: it says so", text(tree()).includes("This isn't a color."));
click("Save");
ok("... and isn't saved", tree() && !users()[2].usernameColor);
type(1, " #F00 ");
ok("a colour: nothing to complain about", !text(tree()).includes("This isn't a color."));
click("Save");
check("saved as Vencord saves it", users()[2].usernameColor, "ff0000");
check("above messages and in the member list", [colorAbove(), colorInList()], [RED, RED]);
check("not over a role's colour, nor on somebody else", [colorAbove("1"), colorInList("1"), colorInList("", "3")], ["", "", ""]);
save("2", { usernameColor: "ff0000", flags: 64 });
check("over it, with that switch", [colorAbove("1"), colorInList("1")], [RED, RED]);
check("nowhere else", C.userColor("voice", "5", "2", "Alice"), "");
save("2", { usernameColor: "000000" });
check("black is a colour too", colorAbove(), String(0x010101));
save("2", { usernameColor: 5 });
check("a saved value that is none", colorAbove(), "");

// ---- Settings from Vencord, and undoing it ----
save("2", { username: "Ally", usernameColor: "ff0000", flags: 65 });
open("2");
type(0, "Al");
click("Save");
check("Vencord's other fields are kept", users()[2], { username: "Al", usernameColor: "ff0000", pronouns: "", flags: 65 });
// The same window from a profile's "..." menu.
open("2", "user-profile-actions");
click("Reset All");
click("Save");
check("Reset All removes the user", users(), {});
check("Discord's name is back", above("Alice"), "");

save("2", { username: "Ally" });
enabled = false;
C.sync();
check("plugin off: Discord's names and profiles", [above("Alice"), reply("Alice"), member("Alice"), dm("Alice"), profile("2", body)], ["", "", "", "", body]);

done();
