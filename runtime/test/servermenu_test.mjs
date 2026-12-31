// Node test: PauseInvitesForever and ReadAllNotificationsButton through the real cinder.js: which menu they are
// in, and that pausing invites asks first. Run: node test/servermenu_test.mjs (needs tools/npm install).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let hold = false; const held = [];   // hold: Discord answers when the test says so
let serverMenus = true, modals = true, now = 1000;
const requests = [], notes = [], slots = new Map(), opened = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, serverMenus: () => serverMenus,
    uiSet: (slot, json) => { if (json) slots.set(slot, JSON.parse(json)); else slots.delete(slot); },
    notify: (...a) => { notes.push(a.join(" ")); return true; },
    modalOpen: key => { if (modals) opened.push(key); return modals; },
    modalClose: key => { setImmediate(() => C.modalClosed(key)); return true; },   // a moment later, as Discord does
    rest: (id, method, url, body) => {
        requests.push([method, url, body && JSON.parse(body)]);
        const done = () => globalThis.__cinderRestDone(id, 200, JSON.stringify(method === "GET" ? { id: "50", features: ["COMMUNITY"] } : {}), "");
        if (hold && (url.startsWith("/guilds") || url === "/read-states/ack-bulk")) held.push(done); else setImmediate(done);
        return true;
    },
});
const [{ default: Plugin }, { default: ReadAll }, { ReadStateStore }] = await bundle([
    "plugins/pauseInvitesForever/index.tsx", "plugins/readAllNotificationsButton/index.tsx", "cinder/stores"
]);
C.sync();
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); now += 1000; C.tick(); };
const server = (id, name, permissions) => ({ id, properties: { id, name, owner_id: "9" }, name, owner_id: "9", features: [], roles: [{ id, permissions }], channels: [{ id: `${id}1`, type: 0, name: "general", last_message_id: "900" }] });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, users: [], private_channels: [],
    guilds: [server("50", "Forge", String(1n << 28n | 1024n)), server("60", "Guest here", "1024"), server("70", "Harbour", String(1n << 28n | 1024n))], merged_members: [[{ user_id: "1", roles: [] }], [{ user_id: "1", roles: [] }], [{ user_id: "1", roles: [] }]] } }));
const OURS = ["PauseInvitesForever", "ReadAllNotificationsButton"];
const menu = guild => JSON.parse(C.navMenu("guild-context", guild)).filter(i => OURS.includes(i.plugin));
const message = { id: "7", channel_id: "501", guild_id: "50", author: { id: "9", username: "x" }, content: "hi" };
const inMessage = m => OURS.flatMap(p => { const made = C.messageMenu(p, JSON.stringify(m)); return made ? JSON.parse(made).add.map(e => ({ plugin: p, ...e })) : []; });
const choose = item => C.menuAction(item.plugin, `guild-context|${item.id}`);
const text = n => typeof n === "string" ? n : [n?.text ?? n?.s ?? "", ...(n?.c ?? []).map(text)].join(" ");
const button = (n, label) => { if (!n || typeof n !== "object") return undefined; for (const c of n.c ?? []) { const b = button(c, label); if (b) return b; } return n.click !== undefined && text(n).trim() === label ? n : undefined; };

check("in the menu of a server where you may", menu("50").map(i => i.label), ["Pause Invites Indefinitely", "Read All Notifications (All Servers)"]);
check("where you may not pause invites", menu("60").map(i => i.label), ["Read All Notifications (All Servers)"]);
check("no longer in the menu of messages", inMessage(message).map(e => e.label), []);

choose(menu("50")[0]);
await settle();
const slot = `modal:${opened[0]}`;
check("choosing it asks, and does nothing yet", [opened.length, requests.filter(r => r[1].startsWith("/guilds"))], [1, []]);
check("the question names the server", text(slots.get(slot)).includes('Pause all invites to "Forge"?'), true);
choose(menu("50")[0]);
await settle();
check("chosen again: still one question", [opened.length, slots.has(slot)], [1, true]);
C.uiClick(button(slots.get(slot), "Cancel").click, 0);
await settle();
check("Cancel: nothing is sent, and it is closed", [requests.filter(r => r[1].startsWith("/guilds")), slots.has(slot)], [[], false]);
const last = () => `modal:${opened.at(-1)}`, press = label => C.uiClick(button(slots.get(last()), label).click, 0);
choose(menu("50")[0]);
await settle();
press("Pause Invites");
await settle(); await settle();
check("yes: the current list of features, and the new one", requests.filter(r => r[1].startsWith("/guilds")), [["GET", "/guilds/50", ""], ["PATCH", "/guilds/50", { features: ["COMMUNITY", "INVITES_DISABLED"] }]]);
check("the question is gone", slots.has(last()), false);

// ---- the answer to a question that no longer counts ----
hold = true;
const patches = () => requests.filter(r => r[0] === "PATCH").length;
for (const [name, does] of [
    ["Cancel", () => press("Cancel")],
    ["the window is closed", () => C.modalClosed(opened.at(-1))],
    ["the plugin is switched off", () => { Plugin.stop(); Plugin.start?.(); }],
    ["the question is asked for another server", () => choose(menu("70")[0])],
    ["the permission is gone", () => C.flux("GUILD_ROLE_UPDATE", JSON.stringify({ op: 0, t: "GUILD_ROLE_UPDATE", d: { guild_id: "50", role: { id: "50", permissions: "1024" } } }))],
]) {
    requests.length = notes.length = 0;
    choose(menu("50")[0]);
    await settle();
    press("Pause Invites");
    await settle();
    const asked = held.length;
    does();
    held.shift()();
    await settle(); await settle();
    check(`yes, and then ${name}: nothing is changed, and nothing is said`, [asked, patches(), notes], [1, 0, []]);
}
C.flux("GUILD_ROLE_UPDATE", JSON.stringify({ op: 0, t: "GUILD_ROLE_UPDATE", d: { guild_id: "50", role: { id: "50", permissions: String(1n << 28n | 1024n) } } }));
requests.length = 0;
choose(menu("50")[0]);
await settle();
press("Pause Invites"); await settle(); press("Cancel"); await settle();
choose(menu("50")[0]);
await settle();
press("Pause Invites"); await settle();
held.shift()(); await settle();
check("asked twice for one server: the first yes changes nothing", patches(), 0);
held.shift()(); await settle(); await settle();
hold = false;
while (held.length) held.shift()();
await settle();
check("the second does, once", patches(), 1);

// ---- as on macOS: no server menus, no windows ----
serverMenus = modals = false;
requests.length = notes.length = 0;
const there = inMessage(message);
check("without server menus they are in the menu of messages", there.map(e => e.label), ["Pause Invites Indefinitely", "Read All Notifications (All Servers)"]);
check("not where you may not", inMessage({ ...message, channel_id: "601", guild_id: "60" }).map(e => e.label), ["Read All Notifications (All Servers)"]);
const pick = async (guild = "50") => { const e = inMessage({ ...message, channel_id: `${guild}1`, guild_id: guild })[0]; C.menuAction(e.plugin, e.id); for (let i = 0; i < 3; i++) { await settle(); now -= 1000; } };
const sent = () => requests.filter(r => r[0] === "PATCH").map(r => r[1]), said = name => notes.filter(n => n.includes(name) && n.includes("again within 30 seconds")).length;
await pick();
check("no window: the first time only explains, and names the server", [sent(), said("Forge")], [[], 1]);
await pick();
now += 900;
await pick();
check("a double click counts as one", [sent(), said("Forge")], [[], 1]);
now += 30_000;
await pick();
check("too late: it explains again", [sent(), said("Forge")], [[], 2]);
now += 5000;
await pick("70");
check("another server in between: that one is explained", [sent(), said("Harbour")], [[], 1]);
now += 5000;
await pick();
check("and the first starts over", [sent(), said("Forge")], [[], 3]);
now += 10_000;
await pick();
check("twice for the same server within 30 seconds: done, for that server", sent(), ["/guilds/50"]);
now += 5000;
await pick();
check("and the next time it explains again", [sent().length, said("Forge")], [1, 4]);
Plugin.stop();
Plugin.start?.();
now += 5000;
await pick();
check("off and on: it starts over", [sent().length, said("Forge")], [1, 5]);
modals = true;                      // a window can be opened after all, and is cancelled
now += 5000;
await pick();
press("Cancel");
await settle();
modals = false;
now += 5000;
await pick();
check("a window in between: the first choice before it doesn't count", [sent().length, said("Forge")], [1, 6]);
hold = true;
now += 5000;
await pick();
now += 5000;
await pick("70");
held.shift()(); hold = false;
await settle(); await settle();
check("chosen twice, and then for another server before Discord answers: nothing is changed", sent().length, 1);

// Read All sends 100 at a time. Both accounts have the same channels and distinct read positions.
serverMenus = true;
const login = (id, ack) => {
    const guild = server("50", "Forge", "1024");
    guild.channels = Array.from({ length: 101 }, (_, i) => ({ id: String(1000 + i), type: 0, name: "general", last_message_id: "900" }));
    const entries = guild.channels.map(c => ({ id: c.id, last_message_id: ack }));
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
        user: { id, username: "test" }, guilds: [guild], merged_members: [[{ user_id: id, roles: [] }]], read_state: { entries }
    } }));
};
const read = () => menu("50").find(i => i.plugin === "ReadAllNotificationsButton");
const batches = () => requests.filter(r => r[1] === "/read-states/ack-bulk").map(r => r[2].read_states.length);
const reports = () => notes.filter(line => line.includes("Read All")).length;
login("2", "100");
hold = true;
requests.length = notes.length = 0;
const oldMenu = read();
choose(oldMenu); choose(oldMenu);
await settle();
check("one batch even for two clicks", batches(), [100]);
login("3", "200");
const currentMenu = read();
choose(oldMenu);
await settle();
check("late click after a different account opens the menu", batches(), [100]);
choose(currentMenu);
await settle();
check("new account can start with the old request pending", batches(), [100, 100]);
held.shift()();
await settle();
check("old response leaves the new account alone", [ReadStateStore.ackMessageId("1000"), batches(), reports()], ["200", [100, 100], 0]);
choose(currentMenu);
await settle();
check("old response cannot release the current job", batches(), [100, 100]);
C.flux("MESSAGE_ACK", JSON.stringify({ d: { channel_id: "1001", message_id: "950" } }));
held.shift()();
await settle();
check("new login reaches its last batch", [ReadStateStore.ackMessageId("1000"), batches()], ["900", [100, 100, 1]]);
check("the delayed batch never rolls a newer read position back", ReadStateStore.ackMessageId("1001"), "950");
held.shift()();
await settle();
check("one report after 101 acknowledgements", [ReadStateStore.ackMessageId("1100"), reports()], ["900", 1]);
login("4", "300");
choose(read());
await settle();
ReadAll.stop();
held.shift()();
await settle();
check("stopped plugin ignores the response", [ReadStateStore.ackMessageId("1000"), batches(), reports()], ["300", [100, 100, 1, 100], 1]);
done();
