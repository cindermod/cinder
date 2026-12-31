// Node test: what Discord's message headers ask the native side whenever they are built, whether a plugin shows
// something there (core/names_used.h). It is told when such a plugin or decoration comes or goes, also when the
// answer stays the same, as the headers that are there are then drawn again.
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
const [Messages] = await bundle(["@api/MessageDecorations", { ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Times", renderMessageDecoration: () => "x" });
    definePlugin({ name: "Names", messageAuthorName: () => "x" });
    definePlugin({ name: "Colours", userColor: () => null });
    definePlugin({ name: "Both", renderMessageDecoration: () => "x", messageAuthorName: () => "x" });
    definePlugin({ name: "Broken", messageAuthorName: () => "x", start() { throw new Error("no"); } });
    definePlugin({ name: "BrokenStop", messageAuthorName: () => "x", stop() { throw new Error("no"); } });
    definePlugin({ name: "Other", onMessageClick() { } });
` }]);
const after = fn => { told = []; fn(); return told; };
const turn = (name, to) => after(() => { to ? on.add(name) : on.delete(name); C.sync(); });

const h = fs.readFileSync(path.join(R, "core/names_used.h"), "utf8");
check("the bits the hooks ask for", [...h.matchAll(/kNames(\w+) = (\d+)/g)].map(m => [m[1], +m[2]]), [["Time", 1], ["Author", 2], ["Color", 4], ["Channel", 64], ["Clicks", 128]]);
// They are asked while Discord draws, so without what other JavaScript left behind: promise jobs, and a collection of
// everything there is (JsWork::paint).
const js = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8");
check("no jobs and no garbage collection while Discord draws", ["messageDecoration", "messageAuthorName", "authorColor", "channelListName"].filter(f => !new RegExp(`JsScope js\\(\\d+, JsWork::paint\\);\\s*(?:std::string r|out) = ask_names\\("${f}"`).test(js)), []);
C.sync();
check("nothing is on", told.filter(b => b), []);
check("one that shows nothing at names", turn("Other", true).filter(b => b), []);
check("message times", turn("Times", true), [1]);
check("and author names", turn("Both", true), [3]);
check("another plugin with the same: the headers are drawn again", turn("Names", true), [3]);
check("at once", waits, false);
check("off: another one still has them", turn("Names", false), [3]);
check("the colours", turn("Colours", true), [7]);
check("each one off again", [...turn("Times", false), ...turn("Both", false), ...turn("Other", false)], [7, 4]);
check("nothing is left", turn("Colours", false), [0]);
check("one that could not start", turn("Broken", true), []);
turn("Broken", false);
// A stop that runs out of its time ends in the middle (here: where its failure is logged). What it showed goes all the same.
turn("BrokenStop", true);
check("a stop that is cut off", [after(() => { on.delete("BrokenStop"); cut = true; try { C.sync(); } catch { } }), cut, after(() => C.afterInterrupt())], [[], false, [0]]);
check("a decoration added by hand", after(() => { Messages.addMessageDecoration("a", () => "x"); Messages.removeMessageDecoration("a"); }), [1, 0]);

const user = id => ({ id, username: "user" + id });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: user("1"), sessions: [], private_channels: [{ id: "50", type: 1, recipients: [user("2")] }] } }));
turn("Times", true);

// Headers that were built while JavaScript was busy are drawn again: once for all of them, and seldom when it goes on.
const run = ms => { clock += ms; C.tick(); };
check("a missed header is told a little later", [after(() => { C.namesMissed(); C.namesMissed(); run(299); }), after(() => run(1)), after(() => run(5001))], [[], [1], []]);
after(() => { C.namesMissed(); run(300); });
check("again soon after: later", [after(() => { C.namesMissed(); run(1999); }), after(() => run(1))], [[], [1]]);
// One whose answer was cut off as it took too long, too, but less and less often when it is again each time.
run(5001);
check("an answer that was cut off is asked for again", [after(() => { C.namesCut(); C.namesCut(); run(299); }), after(() => run(1)), after(() => run(5001))], [[], [1], []]);
check("a plugin that is always too slow: twice as long each time", [300, 2000, 4000, 8000].map(ms => [after(() => { C.namesCut(); run(ms - 1); }), after(() => run(1))]), Array(4).fill([[], [1]]));
run(5001);
check("a busy moment later on: soon again", after(() => { C.namesCut(); run(300); }), [1]);
run(5001);

// On Linux the last headers are asked again when a plugin may say something else, and drawn again only when it does.
await bundle({ ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Device", renderMessageDecoration: p => (globalThis.asked.push(p.message.id), globalThis.statusOf(p.message.author.id)) });
` });
globalThis.asked = [];
const presence = (id, status) => C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { guild_id: "10", user: { id }, status, activities: [], client_status: {} } }));
const news = fn => { globalThis.asked.length = 0; return [after(() => { fn(); run(300); run(1000); }), [...globalThis.asked]]; };
turn("Times", false); turn("Device", true);
const header = (id, by) => C.messageDecoration(JSON.stringify({ id, channel_id: "50", author: user(by) }));
check("two messages", [header("90", "2"), header("91", "3")], ["offline", "offline"]);
check("a presence of an author: drawn again", news(() => presence("2", "idle")), [[1], ["90"]]);
check("an idle Discord isn't woken for each of them", waits, true);
check("of somebody else: nothing", news(() => presence("4", "idle")), [[], []]);
check("the same answer: nothing", news(() => C.rowsChanged(["3"])), [[], ["91"]]);
const member = (id, nick) => C.flux("GUILD_MEMBER_UPDATE", JSON.stringify({ op: 0, t: "GUILD_MEMBER_UPDATE", d: { guild_id: "10", user: user(id), nick, roles: [] } }));
check("a member's nickname or timeout: only that person's are asked", [news(() => member("3", "Al")), news(() => member("4", "Al"))], [[[], ["91"]], [[], []]]);
check("a friend's nickname too", news(() => C.flux("RELATIONSHIP_UPDATE", JSON.stringify({ op: 0, t: "RELATIONSHIP_UPDATE", d: { id: "2", type: 1, nickname: "Al" } }))), [[], ["90"]]);
check("and somebody who is no friend any more, whose nickname goes", [news(() => C.flux("RELATIONSHIP_REMOVE", JSON.stringify({ op: 0, t: "RELATIONSHIP_REMOVE", d: { id: "2", type: 1 } }))), RelationshipStore.getNickname("2")], [[[], ["90"]], undefined]);
// The list that comes with a new connection tells of friends who went, or got a nickname, while there was none.
const readyAgain = relationships => news(() => { C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: user("1"), sessions: [], relationships, private_channels: [{ id: "50", type: 1, recipients: [user("2")] }] } })); for (let i = 0; i < 50; i++) run(1); });
readyAgain([{ id: "2", type: 1 }]);
const nicks = [readyAgain([{ id: "2", type: 1, nickname: "Bo" }]), RelationshipStore.getNickname("2"), readyAgain([{ id: "2", type: 1, nickname: "Bo" }]), readyAgain([]), RelationshipStore.getNickname("2")];
check("a new connection", nicks, [[[], ["90"]], "Bo", [[], []], [[], ["90"]], undefined]);
check("a plugin says that something changed: all are asked, nothing is drawn for the same answers", news(() => C.decorationsOld()), [[], ["90", "91"]]);
check("two soon after each other: the second a second later", [
    after(() => { presence("2", "dnd"); run(300); run(0); }), after(() => { presence("2", "online"); run(300); run(600); }), after(() => run(100))], [[1], [], [1]]);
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
