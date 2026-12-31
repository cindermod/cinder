// Node test: WhoReacted. "Who Reacted" in a message's menu opens a window with a group per reaction: when it asks and what
// for, the order of the people, the limits, blocked people, more than 100, failures. Everybody in here is made up.
// Run: node runtime/test/whoreacted_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map(), asked = [], held = [], opened = [];
let enabled = true, filter = true, uncertain = false, failing = false, now = 1000;
const C = bootCinder({
    changesHeld: () => uncertain, now: () => now, pluginEnabled: name => (name === "WhoReacted" && enabled) || (name === "NoBlockedMessages" && filter), log() { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json), modalOpen: () => true, modalClose: key => C.modalClosed(key),
    imageReady: () => true, imageMarker: src => `[img:${src}]`, openUrl: u => { opened.push(u); return true; },
    rest: (id, method, url) => {
        asked.push(`${method} ${decodeURIComponent(url)}`);
        const [path, query] = url.split("?");
        const name = decodeURIComponent(path.split("/").pop()) + (query.includes("type=1") ? "!" : "");
        const [status, body] = failing ? [500, { message: "no" }] : [200, people[name] ?? []];
        held.push(() => globalThis.__cinderRestDone(id, status, JSON.stringify(body), status === 200 ? "" : `HTTP ${status}`));
        return true;
    },
}, { allowErrors: /Failed to load reactions/ });
const person = (id, name = `p${id}`) => ({ id: String(id), username: name.toLowerCase(), global_name: name, avatar: null });
const FRIEND = person(2, "Fay"), DM = person(3, "Dan"), BLOCKED = person(4, "Bo"), ANN = person(5, "Ann"), CAT = person(6, "Cat");
const people = { "👍": [ANN, BLOCKED, DM, CAT, FRIEND], "👍!": [CAT], "blob:900": Array.from({ length: 100 }, (_, i) => person(1000 + i)), "🚫": [BLOCKED] };
const [{ default: Plugin }, { renderAll }, { MessageStore, RestAPI }] =
    await bundle(["plugins/whoReacted/index.tsx", "cinder/ui", "@webpack/common", "plugins/noBlockedMessages/index.ts"], { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" }, users: [FRIEND, DM, BLOCKED],
    relationships: [{ id: "2", type: 1, user: FRIEND }, { id: "4", type: 2, user: BLOCKED }],
    private_channels: [{ id: "30", type: 1, recipient_ids: ["3"] }, { id: "31", type: 1, recipient_ids: ["2"] }], guilds: [],
} }));
const reaction = (name, normal, burst = 0, id = null) => ({ emoji: { id, name }, count: normal + burst, count_details: { normal, burst }, me: false, me_burst: false, burst_colors: [] });
const messages = {
    50: [reaction("👍", 5, 1), reaction("blob", 240, 0, "900")], 51: [reaction("🚫", 1)], 52: [],
    57: [reaction("👍", 5, 1)],
    53: [reaction("👍", 5)], 54: [reaction("👍", 5)], 56: [reaction("👍", 5, 1)],
};
for (const [id, reactions] of Object.entries(messages))
    C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id, channel_id: "30", author: DM, content: "hi", timestamp: "2026-01-01T00:00:00Z", reactions } }));

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); renderAll(true); };
// Cinder's timers run by its own clock.
const wait = async ms => { await settle(); now += ms; C.tick(); await settle(); };
// The next request goes out 250 ms after an answer.
const answer = async () => { held.shift()(); await wait(250); };
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const windows = () => [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([, v]) => JSON.parse(v)).filter(v => /Who Reacted/.test(text(v)));
const shown = () => windows().map(text).join("|");
const names = () => shown().match(/Fay|Dan|Bo|Ann|Cat|Unknown user/g) ?? [];
const items = id => {
    const children = [];
    Plugin.contextMenus.message(children, { message: MessageStore.getMessage("30", id) });
    return children.map(c => c.props);
};
const open = async id => { C.runAs("WhoReacted", items(id)[0].action); await wait(1); };
const clickId = label => {
    const at = nodes(windows()[0]).filter(x => x.click && text(x).includes(label)).pop();
    if (!at) throw new Error(`no "${label}" to click in ${shown()}`);
    return at.click;
};
const click = async label => { C.uiClick(clickId(label), 0); await settle(); };
const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d: { channel_id: "30", message_id: "50", emoji: { id: null, name: "👍" }, burst: false, ...d } }));

check("the menu has one entry, nothing is asked for", [items("50").map(i => i.label), asked], [["Who Reacted"], []]);
check("no reactions: no entry", items("52").length, 0);

const nativeItem = id => JSON.parse(C.messageMenu("WhoReacted", JSON.stringify(MessageStore.getMessage("30", id)))).add[0];
const firstItem = nativeItem("50"), nextItem = nativeItem("51");
check("different messages have distinct actions", firstItem.id !== nextItem.id, true);
C.menuAction("WhoReacted", firstItem.id);
await wait(1);
check("a delayed click cannot open another message's reactions", [windows().length, asked.length], [0, 0]);

C.menuAction("WhoReacted", nativeItem("50").id);
await wait(1);
check("the window opens at once: a group per reaction, super reactions apart, all loading",
    [windows().length, /Who Reacted.*👍.*5.*Loading\.\.\..*👍.*1 · Super Reaction.*Loading\.\.\..*emojis\/900\.webp.*240.*Loading\.\.\./s.test(shown())], [1, true]);
check("one request at a time, the first group first", asked, ["GET /channels/30/messages/50/reactions/👍?limit=100&type=0"]);
await answer();
check("friends, then people with a DM, then Discord's order; nobody blocked", names(), ["Fay", "Dan", "Ann", "Cat"]);
check("then the next request", asked.slice(1), ["GET /channels/30/messages/50/reactions/👍?limit=100&type=1"]);
await answer();
await answer();
check("three groups, three requests", [asked.length, held.length, shown().includes("Loading")], [3, 0, false]);
check("more than 100: says what is missing", shown().includes("Discord only gives 100 of the 240 people. Friends among the others aren't shown here."), true);
const rows = () => (shown().match(/p1\d\d\d/g) ?? []).length;
check("a long list is shown a part at a time", [rows(), shown().includes("Show more (75)")], [25, true]);
await click("Show more");
check("Show more", [rows(), shown().includes("Show more (50)")], [50, true]);
await click("Fay");
check("a click on a person opens their profile", opened, ["https://discord.com/users/2"]);
Plugin.settings.store.clickableAvatars = false;
await settle();
check("... not with clickableAvatars off", nodes(windows()[0]).some(x => x.click && text(x).includes("Fay")), false);
Plugin.settings.store.clickableAvatars = true;

event("MESSAGE_REACTION_ADD", { user_id: "77" });
await settle();
check("somebody reacts meanwhile, known by id only", names(), ["Fay", "Dan", "Ann", "Cat", "Unknown user", "Cat"]);
const oldPerson = clickId("Ann"), oldLast = clickId("p1049");
await settle();
check("a redraw alone keeps a profile action", clickId("Ann"), oldPerson);
const beforeRemoval = [opened.length, asked.length];
event("MESSAGE_REACTION_REMOVE", { user_id: "5" });
C.uiClick(oldPerson, 0);
await settle();
check("somebody takes it back", names(), ["Fay", "Dan", "Cat", "Unknown user", "Cat"]);
C.uiClick(oldPerson, 0);
await settle();
C.uiClick(oldLast, 0);
await settle();
check("a displaced last row cannot turn into Show more", rows(), 50);
check("a queued click opens neither the removed person nor a different row", [opened.length, asked.length], beforeRemoval);
await click("Dan");
check("a current click still opens the chosen person", opened.at(-1), "https://discord.com/users/3");
await click("✕");
await open("50");
check("opened again: there at once, no new request", [names().length, asked.length], [5, 3]);
await click("✕");

asked.length = 0;
await open("51");
await answer();
check("only blocked people reacted: no group", shown().includes("There are no reactions to show."), true);
await click("✕");
check("... and no entry any more", items("51").length, 0);

// Stopping between requests cancels the 250 ms timer.
Plugin.flux.CONNECTION_OPEN();
asked.length = 0;
await open("56");
held.shift()();
await settle();
enabled = false;
C.sync();
await settle();
check("stopping during the delay discards the next group", [windows().length, held.length], [0, 0]);
enabled = true;
C.sync();
await open("54");
check("re-enabling starts a fresh queue", [held.length, asked.length, asked.at(-1)?.includes("/54/")], [1, 2, true]);
await answer();
await click("✕");
Plugin.flux.CONNECTION_OPEN();
asked.length = 0;

// A long session keeps a recent list but drops old closed groups.
for (let n = 0; n < 33; n++) {
    const id = String(500 + n);
    event("MESSAGE_CREATE", { id, author: DM, content: "hi", timestamp: "2026-01-01T00:00:00Z", reactions: messages[53] });
    await open(id);
    await answer();
    await click("✕");
}
asked.length = 0;
await open("532");
check("the recent group stays cached", asked.length, 0);
await click("✕");
await open("501");
check("even the 32nd most recent group stays cached", asked.length, 0);
await click("✕");
await open("500");
check("the oldest closed group loads again", asked.length, 1);
await answer();
await click("✕");

Plugin.flux.CONNECTION_OPEN();
const originalGet = RestAPI.get;
try {
    RestAPI.get = () => { throw new Error("offline"); };
    await open("56");
} finally {
    RestAPI.get = originalGet;
}
await wait(250);
check("a synchronous failure lets the queued super reaction load", [shown().includes("Couldn't load"), held.length], [true, 1]);
await answer();
check("the super reaction still has its user", names(), ["Cat"]);
await click("✕");

asked.length = 0;
failing = true;
await open("53");
await answer();
await settle();
check("a failure is said, and not tried again by itself", [shown().includes("Couldn't load who reacted. Open this window again to retry."), asked.length], [true, 1]);
await click("✕");
failing = false;
await open("53");
await answer();
check("opened again: loaded", [names(), asked.length], [["Fay", "Dan", "Ann", "Cat"], 2]);
await click("✕");

asked.length = 0;
Plugin.flux.CONNECTION_OPEN();
await open("50");
await click("✕");
await answer();
check("closed early: what still waited isn't asked for", asked.length, 1);

Plugin.flux.CONNECTION_OPEN();
await open("54");
const change = { messageId: "54", emoji: { name: "👍" }, burst: false };
Plugin.flux.MESSAGE_REACTION_REMOVE({ ...change, userId: "5" });
Plugin.flux.MESSAGE_REACTION_REMOVE({ ...change, userId: "6" });
Plugin.flux.MESSAGE_REACTION_ADD({ ...change, userId: "6" });
await answer();
check("a late list respects removals and a subsequent re-add", names(), ["Fay", "Dan", "Cat"]);
await click("✕");
Plugin.flux.CONNECTION_OPEN();

asked.length = 0;
await open("50");
Plugin.flux.CONNECTION_OPEN();
await answer();
check("reconnect closes the old list and drops its queue", [windows().length, asked.length, held.length], [0, 1, 0]);

// The batch shape used by cinder/stores, including a user known only by id.
const spark = { id: null, name: "✨" };
const batch = (id, ...reactions) => event("MESSAGE_REACTION_ADD_MANY", { message_id: id, reactions });
const sparkUsers = () => shown().match(/Fay|Dan|Bo|Zed|Ted|Unknown user/g) ?? [];
for (const u of [person(220, "Zed"), person(221, "Ted")]) event("USER_UPDATE", u);
people["✨"] = [FRIEND];
people["✨!"] = [DM];
const sparkMessage = id => event("MESSAGE_CREATE", { id, author: DM, content: "hi",
    timestamp: "2026-01-01T00:00:00Z", reactions: [reaction("✨", 1, 1)] });
sparkMessage("661");
sparkMessage("662");
asked.length = 0;
batch("662", { emoji: spark, users: ["220"] });
await wait(300);
check("a batch alone never opens or loads anything", [windows().length, asked.length], [0, 0]);
await open("661");
await answer(); await answer();
batch("661", { emoji: spark, users: ["220", { id: "4" }] }, { emoji: spark, burst: true, users: [{ id: "221" }] });
await settle();
check("batch adds users to both lists and filters blocked people", sparkUsers(), ["Fay", "Zed", "Dan", "Ted"]);
batch("661", { emoji: spark, users: ["220", { id: "220" }] });
await settle();
check("repeated batch users do not duplicate or reload", [sparkUsers(), asked.length], [["Fay", "Zed", "Dan", "Ted"], 2]);
await click("✕");
batch("661", { emoji: spark, users: ["222"] });
await open("661");
check("a cached closed list receives batched reactions", [sparkUsers(), asked.length], [["Fay", "Zed", "Unknown user", "Dan", "Ted"], 2]);
await click("✕");
Plugin.flux.CONNECTION_OPEN();
await open("662");
const remove = user_id => event("MESSAGE_REACTION_REMOVE", { message_id: "662", emoji: spark, user_id });
remove("2");
batch("662", { emoji: spark, users: ["2", "220", "221"] });
remove("220");
people["✨"] = [FRIEND, person(220, "Zed")];
await answer(); await answer();
check("the last event wins while loading a batch", sparkUsers(), ["Fay", "Ted", "Dan"]);
await click("✕");
Plugin.flux.CONNECTION_OPEN();

asked.length = 0;
await open("56");
event("MESSAGE_REACTION_REMOVE_ALL", { message_id: "56" });
await answer();
check("obsolete queued groups are skipped", asked.length, 1);
await click("✕");
Plugin.flux.CONNECTION_OPEN();

asked.length = 0;
await open("54");
await open("50");
await click("✕");
await answer();
check("closing one window keeps the other queue", [windows().length, asked.length, held.length], [1, 2, 1]);
await click("✕");
await answer();
Plugin.flux.CONNECTION_OPEN();

Plugin.settings.store.reactionLimit = 1;
check("reactionLimit", [items("50").length, items("54").length], [0, 1]);
Plugin.settings.store.reactionLimit = 8;
Plugin.settings.store.reactorLimit = 4;
asked.length = 0;
filter = false;
C.sync();
check("no filtering: a group over the limit stays hidden", [items("54").length, items("50").length], [0, 1]);
filter = true;
C.sync();
check("one blocked user can bring five down to four without asking on menu open", [items("54").length, asked.length], [1, 0]);
await open("54");
await answer();
check("five total, four visible", [names(), asked.length], [["Fay", "Dan", "Ann", "Cat"], 1]);
await click("✕");
await open("54");
check("the cached list agrees", [names(), asked.length], [["Fay", "Dan", "Ann", "Cat"], 1]);
await click("✕");
Plugin.settings.store.reactorLimit = 3;
check("the filtered list still respects a lower limit", items("54").length, 0);
Plugin.settings.store.reactorLimit = 4;
Plugin.flux.CONNECTION_OPEN();
const blocking = C.plugins.find(p => p.name === "NoBlockedMessages");
event("RELATIONSHIP_UPDATE", { id: "4", type: 0, user_ignored: true });
blocking.settings.store.applyToIgnoredUsers = false;
check("ignoring disabled: the group is over the limit", items("54").length, 0);
blocking.settings.store.applyToIgnoredUsers = true;
blocking.settings.store.ignoreMessages = false;
check("ignoring enabled independently of incoming messages", items("54").length, 1);
await open("54");
await answer();
check("four are shown after ignoring one", names(), ["Fay", "Dan", "Ann", "Cat"]);
await click("✕");
blocking.settings.store.ignoreMessages = true;
event("RELATIONSHIP_UPDATE", { id: "4", type: 0, user_ignored: false });
event("RELATIONSHIP_ADD", { id: "77", type: 2 });
Plugin.flux.CONNECTION_OPEN();
asked.length = 0;
await open("54");
await answer();
check("the blocked user did not react, so five are too many", [asked.length, shown().includes("There are no reactions to show.")], [1, true]);
await click("✕");
check("a known over-limit group stays hidden", [items("54").length, asked.length], [0, 1]);
event("RELATIONSHIP_REMOVE", { id: "77", type: 0 });
event("RELATIONSHIP_UPDATE", { id: "4", type: 2, user_ignored: false });
Plugin.settings.store.reactorLimit = 0;

// The response is capped at 100, even when the message says there were 101.
const atLimits = id => [100, 110, 0].map(limit => {
    Plugin.settings.store.reactorLimit = limit;
    return items(id).length;
});
const large = (id, count) => event("MESSAGE_CREATE", { id, author: DM, content: "hi",
    timestamp: "2026-01-01T00:00:00Z", reactions: [reaction("blob", count, 0, "900")] });
const firstHundred = people["blob:900"];
for (const hiding of [false, true]) {
    const id = hiding ? "5021" : "5020";
    filter = hiding;
    C.sync();
    Plugin.flux.CONNECTION_OPEN();
    people["blob:900"] = hiding ? [BLOCKED, ...firstHundred.slice(1)] : firstHundred;
    const expected = hiding ? [1, 1, 1] : [0, 1, 1];
    large(id, 101);
    check("101 before loading, hiding " + hiding, atLimits(id), expected);
    await open(id); await answer(); await click("✕");
    check("101 cached, hiding " + hiding, atLimits(id), expected);
    Plugin.flux.CONNECTION_OPEN();
    check("101 after reconnect, hiding " + hiding, atLimits(id), expected);
}
people["blob:900"] = firstHundred;
filter = false; C.sync();
large("5022", 100);
await open("5022"); await answer(); await click("✕");
const extra = { message_id: "5022", user_id: "3011", emoji: { name: "blob", id: "900" } };
check("100 cached before the extra reaction", atLimits("5022"), [1, 1, 1]);
event("MESSAGE_REACTION_ADD", extra);
check("a new reaction crosses the limit", atLimits("5022"), [0, 1, 1]);
event("MESSAGE_REACTION_REMOVE", extra);
check("removing the extra reaction restores the group", atLimits("5022"), [1, 1, 1]);
filter = true; C.sync();

for (const id of ["2", "4"]) C.flux("RELATIONSHIP_REMOVE", JSON.stringify({ op: 0, t: "RELATIONSHIP_REMOVE", d: { id, type: 0 } }));
Plugin.flux.CONNECTION_OPEN();
C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "55", channel_id: "30", author: DM, content: "hi", timestamp: "2026-01-01T00:00:00Z", reactions: [reaction("👍", 5)] } }));
await open("55");
await answer();
check("without a friends list: Discord's order", names(), ["Ann", "Bo", "Dan", "Cat", "Fay"]);
await click("✕");
Plugin.flux.CONNECTION_OPEN();
asked.length = 0;
const removed = items("57")[0];
await open("57");
event("MESSAGE_DELETE", { id: "57" });
await answer();
C.runAs("WhoReacted", removed.action);
await wait(250);
check("a deleted message closes its window and drops the second group", [windows().length, items("57").length, asked.length, held.length], [0, 0, 1, 0]);
asked.length = 0;
const stale = items("50")[0];
await open("50");
event("CHANNEL_DELETE", { id: "30", type: 1 });
await answer();
C.runAs("WhoReacted", stale.action);
await wait(250);
check("deleted channel drops queued requests and stale menu", [windows().length, asked.length], [0, 1]);
const role = permissions => ({ id: "80", name: "@everyone", permissions });
event("GUILD_CREATE", { id: "80", roles: [role("1024")], channels: [{ id: "81", type: 0, name: "news" }] });
await settle();
let news = { id: "82", channel_id: "81", reactions: [reaction("👍", 5)] };
const menu = () => {
    const children = [];
    Plugin.contextMenus.message(children, { message: news });
    return children[0]?.props.action;
};
check("visible read-only channel is supported", !!menu(), true);
Plugin.settings.store.disableReadOnlyChannels = true;
check("read-only preference still works", !!menu(), false);
Plugin.settings.store.disableReadOnlyChannels = false;

const savedNews = news;
event("CHANNEL_CREATE", { id: "87", type: 0, guild_id: "80", name: "parent" });
event("THREAD_CREATE", { id: "88", type: 11, guild_id: "80", parent_id: "87", name: "topic" });
await settle();
news = { ...news, id: "89", channel_id: "88", reactions: messages[57] };
const threadAction = menu();
C.runAs("WhoReacted", threadAction);
await wait(250);
check("a thread with a visible parent opens", [windows().length, held.length], [1, 1]);
const beforeParent = asked.length;
event("CHANNEL_DELETE", { id: "87", type: 0, guild_id: "80" });
await answer();
C.runAs("WhoReacted", threadAction);
await wait(250);
check("parent deletion closes the thread list and drops its queue and menu",
    [windows().length, !!menu(), held.length, asked.length], [0, false, 0, beforeParent]);
news = savedNews;

C.runAs("WhoReacted", menu());
await wait(250);
await answer();
event("GUILD_ROLE_UPDATE", { guild_id: "80", role: role("0") });
await settle();
check("losing access closes the reaction list and hides the menu", [windows().length, !!menu()], [0, false]);
event("GUILD_ROLE_UPDATE", { guild_id: "80", role: role("1024") });
C.runAs("WhoReacted", menu());
await wait(250);
check("restored access requires a fresh list", [held.length, shown().includes("Loading")], [1, true]);
await answer();
const oldAction = menu();
event("MESSAGE_DELETE_BULK", { channel_id: "81", ids: ["83", "84"] });
await settle();
check("other deletions keep the open list", windows().length, 1);
event("MESSAGE_DELETE_BULK", { channel_id: "81", ids: ["82", "85"] });
await settle();
C.runAs("WhoReacted", oldAction);
await wait(250);
check("bulk deletion also invalidates a menu outside the store", [windows().length, !!menu(), held.length], [0, false, 0]);
for (let batch = 0; batch < 3; batch++)
    event("MESSAGE_DELETE_BULK", { channel_id: "81", ids: Array.from({ length: 100 }, (_, i) => String(1000 + batch * 100 + i)) });
C.runAs("WhoReacted", oldAction);
await wait(250);
check("a menu cannot outlive the recent deletion history", [windows().length, held.length], [0, 0]);
Plugin.flux.CONNECTION_OPEN();
C.runAs("WhoReacted", oldAction);
await wait(250);
check("reconnecting cannot reactivate a menu from the old session", [windows().length, held.length], [0, 0]);
news = { ...news, id: "86" };
C.runAs("WhoReacted", menu());
await wait(250);
uncertain = true;
await answer();
await click("✕");
uncertain = false;
const savedAction = menu();
C.runAs("WhoReacted", savedAction);
await wait(250);
check("a reply discarded before notification can be retried", held.length, 1);
uncertain = true;
C.accountsChanged();
await settle();
check("uncertain account closes the list and hides its menu", [windows().length, !!menu(), held.length], [0, false, 1]);
await answer();
uncertain = false;
C.accountsChanged();
C.runAs("WhoReacted", savedAction);
await wait(250);
check("a stale menu stays closed when the account returns", [windows().length, held.length], [0, 0]);
C.runAs("WhoReacted", menu());
await wait(250);
check("a late response does not cross the account change", held.length, 1);
await answer();
C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
await settle();
check("logout closes the list before another login", [windows().length, !!menu()], [0, false]);
const again = session_id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    session_id, user: { id: "9", username: "other" }, guilds: [], private_channels: [{ id: "90", type: 1, recipient_ids: ["3"] }]
} }));
again("second");
await settle();
news = { ...news, id: "91", channel_id: "90" };
const beforeResume = menu();
C.runAs("WhoReacted", beforeResume);
await wait(250);
await answer();
check("the other account has an open list", windows().length, 1);
C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }));
await settle();
check("a missed resume after switching accounts drops the list", [windows().length, !!menu()], [0, false]);
again("confirmed");
await settle();
C.runAs("WhoReacted", beforeResume);
await wait(250);
check("a stale action cannot open after reconfirmation", windows().length, 0);
C.runAs("WhoReacted", menu());
await wait(250);
check("confirmation requires a fresh list", held.length, 1);
await answer();
await click("✕");
done();
