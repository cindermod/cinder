// Node test: what Discord's rows and message headers ask the native side for every frame, whether a plugin shows
// something at names (core/names_used.h). It is told when such a plugin or decorator comes or goes, also when the
// answer stays the same, as the rows that are there are then built again. And the text of a DM row.
// Run: node runtime/test/names_used_test.mjs
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const on = new Set();
let told = [], waits, clock = 100000, cut = false;
const saved = {};
const C = bootCinder({ now: () => clock, settingGet: (p, k) => saved[p + k], settingSet: (p, k, v) => { saved[p + k] = v; }, pluginEnabled: name => on.has(name), decorationsChanged: () => { }, namesUsed: (bits, canWait) => { told.push(bits); waits = canWait; },
    log() { if (cut) { cut = false; throw new Error("cut off"); } },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }) }, { allowErrors: /Broken/ });
const { PresenceStore, RelationshipStore } = await bundle("cinder/stores");
globalThis.statusOf = id => PresenceStore.getStatus(id);
const [Members, Messages] = await bundle(["@api/MemberListDecorators", "@api/MessageDecorations", { ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Rows", renderMemberListDecorator: p => p.type + " " + p.user.id + (p.guildId ? " " + p.guildId : "") + (p.isOwner ? " owner" : "") });
    definePlugin({ name: "Times", renderMessageDecoration: () => "x" });
    definePlugin({ name: "Names", messageAuthorName: () => "x" });
    definePlugin({ name: "Colours", userColor: () => null });
    definePlugin({ name: "Both", renderMessageDecoration: () => "x", messageAuthorName: () => "x" });
    definePlugin({ name: "Broken", messageAuthorName: () => "x", start() { throw new Error("no"); } });
    definePlugin({ name: "BrokenStop", messageAuthorName: () => "x", stop() { throw new Error("no"); } });
    definePlugin({ name: "Other", onMessageClick() { } });
    definePlugin({ name: "ForceOwnerCrown" });
` }]);
const after = fn => { told = []; fn(); return told; };
const turn = (name, to) => after(() => { to ? on.add(name) : on.delete(name); C.sync(); });

const h = fs.readFileSync(path.join(R, "core/names_used.h"), "utf8");
check("the bits the hooks ask for", [...h.matchAll(/^ +kNames(\w+) = (\d+),/gm)].map(m => [m[1], +m[2]]), [["Time", 1], ["Author", 2], ["Color", 4], ["Member", 8], ["Dm", 16], ["Crown", 32]]);
// They are asked while Discord draws, so without what other JavaScript left behind: promise jobs, and a collection of
// everything there is (JsWork::paint).
const js = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8");
check("no jobs and no garbage collection while Discord draws", ["messageDecoration", "messageAuthorName", "authorColor", "memberDecoration", "dmDecoration", "guildOwner"].filter(f => !new RegExp(`JsScope js\\(\\d+, JsWork::paint\\);\\s*(?:std::string r|out) = ask_names\\("${f}"`).test(js)), []);
C.sync();
check("nothing is on", told.filter(b => b), []);
check("one that shows nothing at names", turn("Other", true).filter(b => b), []);
check("member and DM rows", turn("Rows", true), [24]);
check("and message times", turn("Times", true), [25]);
check("and author names", turn("Both", true), [27]);
check("another plugin with the same: the rows are built again", turn("Names", true), [27]);
check("at once", waits, false);
check("off: another one still has them", turn("Names", false), [27]);
check("the colours", turn("Colours", true), [31]);
check("each one off again", [...turn("Rows", false), ...turn("Times", false), ...turn("Both", false), ...turn("Other", false)], [7, 7, 4]);
check("nothing is left", turn("Colours", false), [0]);
check("one that could not start", turn("Broken", true), []);
turn("Broken", false);
check("ForceOwnerCrown, on and off", [turn("ForceOwnerCrown", true), turn("ForceOwnerCrown", false)], [[32], [0]]);
// A stop that runs out of its time ends in the middle (here: where its failure is logged). What it showed goes all the same.
turn("BrokenStop", true);
check("a stop that is cut off", [after(() => { on.delete("BrokenStop"); cut = true; try { C.sync(); } catch { } }), cut, after(() => C.afterInterrupt())], [[], false, [0]]);

check("a decorator added by hand: member lists alone", after(() => Members.addMemberListDecorator("a", () => "x", "guilds")), [8]);
check("DMs alone as well", after(() => Members.addMemberListDecorator("b", () => "x", "dms")), [24]);
check("taken away", after(() => { Members.removeMemberListDecorator("a"); Members.removeMemberListDecorator("b"); }), [16, 0]);
check("a message decoration", after(() => { Messages.addMessageDecoration("a", () => "x"); Messages.removeMessageDecoration("a"); }), [1, 0]);

// What the rows get. A DM row gives its channel; the user is the channel's.
const user = id => ({ id, username: "user" + id });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: user("1"), sessions: [], private_channels: [
    { id: "50", type: 1, recipients: [user("2")] }, { id: "51", type: 3, recipients: [user("2"), user("3")] }] } }));
turn("Rows", true);
check("a DM", C.dmDecoration("50", ""), "dm 2");
check("a group has no one user", C.dmDecoration("51", ""), "");

// Rows that were built while JavaScript was busy are built again: once for all of them, and seldom when it goes on.
const run = ms => { clock += ms; C.tick(); };
check("a missed row is told a little later", [after(() => { C.namesMissed(); C.namesMissed(); run(299); }), after(() => run(1)), after(() => run(5001))], [[], [24], []]);
after(() => { C.namesMissed(); run(300); });
check("again soon after: later", [after(() => { C.namesMissed(); run(1999); }), after(() => run(1))], [[], [24]]);
// One whose answer was cut off as it took too long, too, but less and less often when it is again each time.
run(5001);
check("an answer that was cut off is asked for again", [after(() => { C.namesCut(); C.namesCut(); run(299); }), after(() => run(1)), after(() => run(5001))], [[], [24], []]);
check("a plugin that is always too slow: twice as long each time", [300, 2000, 4000, 8000].map(ms => [after(() => { C.namesCut(); run(ms - 1); }), after(() => run(1))]), Array(4).fill([[], [24]]));
run(5001);
check("a busy moment later on: soon again", after(() => { C.namesCut(); run(300); }), [24]);
run(5001);

check("a member list", C.memberDecoration("10", "2", "1"), "guild 2 10 owner");
check("a group's member list has no server", C.memberDecoration("0", "2", "0"), "guild 2");

// Linux keeps a built row until Discord has news for it. When what the last rows got isn't what the plugins say now, they
// are built again, and only then.
await bundle({ ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Status", renderMemberListDecorator: p => (globalThis.asked.push(p.user.id), globalThis.statusOf(p.user.id)) });
` });
globalThis.asked = [];
const presence = (id, status) => C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { guild_id: "10", user: { id }, status, activities: [], client_status: {} } }));
const news = fn => { globalThis.asked.length = 0; return [after(() => { fn(); run(300); run(1000); }), [...globalThis.asked]]; };
turn("Rows", false); turn("Status", true);
check("two rows and a DM", [C.memberDecoration("10", "2", "0"), C.memberDecoration("10", "3", "0"), C.dmDecoration("50", "")], ["offline", "offline", "offline"]);
check("a presence of somebody in them: built again", news(() => presence("2", "idle")), [[24], ["2", "2"]]);
check("an idle Discord isn't woken for each of them", waits, true);
check("one that no row shows: nothing", news(() => presence("4", "idle")), [[], []]);
check("the same answer: nothing", news(() => C.rowsChanged(["3"])), [[], ["3"]]);
const asks = ms => { globalThis.asked.length = 0; run(ms); return globalThis.asked.length; };
C.decorationsOld();
check("asking all of them again and again: once a second", [asks(0), (C.decorationsOld(), asks(900)), asks(100)], [3, 0, 3]);
run(1000);
const member = (id, nick) => C.flux("GUILD_MEMBER_UPDATE", JSON.stringify({ op: 0, t: "GUILD_MEMBER_UPDATE", d: { guild_id: "10", user: user(id), nick, roles: [] } }));
check("a member's nickname or timeout: only that person's are asked", [news(() => member("3", "Al")), news(() => member("4", "Al"))], [[[], ["3"]], [[], []]]);
check("a friend's nickname too", news(() => C.flux("RELATIONSHIP_UPDATE", JSON.stringify({ op: 0, t: "RELATIONSHIP_UPDATE", d: { id: "2", type: 1, nickname: "Al" } }))), [[], ["2", "2"]]);
check("and somebody who is no friend any more, whose nickname goes", [news(() => C.flux("RELATIONSHIP_REMOVE", JSON.stringify({ op: 0, t: "RELATIONSHIP_REMOVE", d: { id: "2", type: 1 } }))), RelationshipStore.getNickname("2")], [[[], ["2", "2"]], undefined]);
// The list that comes with a new connection tells of friends who went, or got a nickname, while there was none.
const readyAgain = relationships => news(() => { C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: user("1"), sessions: [], relationships, private_channels: [{ id: "50", type: 1, recipients: [user("2")] }] } })); for (let i = 0; i < 50; i++) run(1); });
readyAgain([{ id: "2", type: 1 }]);
const nicks = [readyAgain([{ id: "2", type: 1, nickname: "Bo" }]), RelationshipStore.getNickname("2"), readyAgain([{ id: "2", type: 1, nickname: "Bo" }]), readyAgain([]), RelationshipStore.getNickname("2")];
check("a new connection", nicks, [[[], ["2", "2"]], "Bo", [[], []], [[], ["2", "2"]], undefined]);
check("two soon after each other: the second a second later", [
    after(() => { presence("2", "dnd"); run(300); run(0); }), after(() => { presence("2", "online"); run(300); run(600); }), after(() => run(100))], [[24], [], [24]]);
turn("Status", false);
// The same for the headers of messages.
await bundle({ ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Device", renderMessageDecoration: p => (globalThis.asked.push(p.message.id), globalThis.statusOf(p.message.author.id)) });
` });
turn("Device", true);
check("a message's header", C.messageDecoration(JSON.stringify({ id: "90", channel_id: "50", author: user("5") })), "offline");
check("a presence of its author: built again", news(() => presence("5", "idle")), [[1], ["90"]]);
check("of somebody else: nothing", news(() => presence("4", "online")), [[], []]);
check("everything is asked when a plugin says so, and nothing is drawn for the same answer", news(() => C.decorationsOld()), [[], ["90"]]);
// Scrolling through a chat asks for hundreds of headers, but the rows of an open list are built once.
turn("Status", true);
check("a list's row", C.memberDecoration("10", "6", "0"), "offline");
for (let i = 0; i < 400; i++) C.messageDecoration(JSON.stringify({ id: String(1000 + i), channel_id: "50", author: user("5") }));
check("the list that is open after a long scroll: still built again", news(() => presence("6", "dnd")), [[25], ["6"]]);
C.messageDecoration(JSON.stringify({ id: "93", channel_id: "50", author: user("7") }));
for (let i = 0; i < 400; i++) C.memberDecoration("10", String(1000 + i), "0");
check("and a chat's headers after a long list", news(() => presence("7", "dnd")), [[25], ["93"]]);
turn("Status", false);
turn("Device", false);
// An author's name as well: another one can be given on a plugin's own page.
await bundle({ ts: `
    import definePlugin from "@utils/types";
    import { definePluginSettings } from "@api/Settings";
    import { OptionType } from "@utils/types";
    const settings = globalThis.renamed = definePluginSettings({ names: { type: OptionType.CUSTOM, default: {} } });
    definePlugin({ name: "Rename", settings, messageAuthorName: (m, name) => (globalThis.asked.push(m.id), settings.store.names[m.author.id] ?? globalThis.newName ?? name) });
` });
turn("Rename", true);
check("an author's name", C.messageAuthorName(JSON.stringify({ id: "92", channel_id: "50", author: user("5") }), "Alice"), "");
check("a plugin's setting changed, the name didn't: nothing", news(() => C.rowsChanged()), [[], ["92"]]);
check("it did: drawn again", news(() => { globalThis.newName = "Bob"; C.rowsChanged(); }), [[2], ["92"]]);
check("a name the plugin saved itself, in its own window", news(() => { globalThis.renamed.store.names = { 5: "Carol" }; }), [[2], ["92"]]);
check("also when it changes the saved list in place", news(() => { globalThis.renamed.store.names[5] = "Dave"; }), [[2], ["92"]]);
check("and saving the same: nothing is drawn", news(() => { globalThis.renamed.store.names = { 5: "Dave" }; }), [[], ["92"]]);
turn("Rename", false);
check("one that is off saves: nothing is asked", news(() => { globalThis.renamed.store.names = {}; }), [[], []]);
check("nobody shows anything: nothing is asked", news(() => presence("2", "idle")), [[], []]);
done();
