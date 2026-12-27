// Node test: WhoReacted. "Who Reacted" in a message's menu opens a window with a group per reaction: when it asks and what
// for, the order of the people, the limits, blocked people, more than 100, failures. Everybody in here is made up.
// Run: node runtime/test/whoreacted_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map(), asked = [], held = [], opened = [];
let failing = false, now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: name => name === "WhoReacted" || name === "NoBlockedMessages", log() { },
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
const [{ default: Plugin }, { renderAll }, { MessageStore }] =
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
const click = async label => {
    const at = nodes(windows()[0]).filter(x => x.click && text(x).includes(label)).pop();
    if (!at) throw new Error(`no "${label}" to click in ${shown()}`);
    C.uiClick(at.click, 0); await settle();
};
const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d: { channel_id: "30", message_id: "50", emoji: { id: null, name: "👍" }, burst: false, ...d } }));

check("the menu has one entry, nothing is asked for", [items("50").map(i => i.label), asked], [["Who Reacted"], []]);
check("no reactions: no entry", items("52").length, 0);

await open("50");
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
event("MESSAGE_REACTION_REMOVE", { user_id: "5" });
await settle();
check("somebody takes it back", names(), ["Fay", "Dan", "Cat", "Unknown user", "Cat"]);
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
check("reactorLimit: a group with more people isn't there", [items("54").length, items("50").length], [0, 1]);
Plugin.settings.store.reactorLimit = 0;

for (const id of ["2", "4"]) C.flux("RELATIONSHIP_REMOVE", JSON.stringify({ op: 0, t: "RELATIONSHIP_REMOVE", d: { id, type: 0 } }));
Plugin.flux.CONNECTION_OPEN();
C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "55", channel_id: "30", author: DM, content: "hi", timestamp: "2026-01-01T00:00:00Z", reactions: [reaction("👍", 5)] } }));
await open("55");
await answer();
check("without a friends list: Discord's order", names(), ["Ann", "Bo", "Dan", "Cat", "Fay"]);
await click("✕");
done();
