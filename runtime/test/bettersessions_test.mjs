// Node test: BetterSessions' new-session notifications through the real cinder.js, over several
// starts (fresh cinder.js and plugin each time, the DataStore kept between them): the first run
// saves the sessions without notifying, later starts notify about new ones as Vencord does, the
// startup check runs with backgroundCheck off, the interval only with it on. Native (REST,
// notifications, storage, clock) is faked. Run: node test/bettersessions_test.mjs
// (needs tools/npm install). After an account switch each account keeps its own list.
import { bootCinder, bundle, check, done } from "./harness.mjs";

let enabled = true;
let failSave = false, duringNotice = null;
let held = false;   // two accounts are connected, or one has just left
let clock = 1000, data = null, sessions = [];
const stored = new Map(), notes = [], requests = [], slots = new Map(), toasts = [];
const session = (id, os, platform, location) => ({ id_hash: id, client_info: { os, platform, location }, approx_last_used_time: "2026-12-18T00:00:00Z" });
// cinder.js replaces setTimeout with its own (run by N.now() and __cinder.tick()); node's is kept here.
const nodeTimeout = globalThis.setTimeout;
const settle = () => new Promise(r => nodeTimeout(r, 10));

// One start of Discord with Cinder: fresh cinder.js and plugin, same storage and settings.
async function start() {
    const C = bootCinder({
        changesHeld: () => held,
        now: () => clock, pluginEnabled: () => enabled, appFocused: () => true,
        settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
        dataLoad: () => data, dataSave: v => { if (failSave) throw new Error("save failed"); data = v; },
        uiSet: (slot, json) => slots.set(slot, json), toast: text => { toasts.push(text); return true; },
        modalOpen: () => true, modalClose: key => { slots.delete(`modal:${key}`); C.modalClosed(key); },
        notify: (title, body) => { notes.push(`${title}: ${body}`); duringNotice?.(); },
        rest: (id, method, url) => {
            if (url.startsWith("/auth/sessions")) requests.push(`${method} ${url}`);
            const answer = (list = sessions) => globalThis.__cinderRestDone(id, 200, JSON.stringify({ user_sessions: list }), "");
            if (waiting) waiting.push(answer);
            else nodeTimeout(answer, 0);
            return true;
        },
    });
    const { default: BetterSessions } = await bundle("plugins/betterSessions/index.tsx");
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [] } }));
    C.sync();
    return { C, BetterSessions };
}
let waiting = null;   // an array: requests are answered by the test
const wait = async (C, ms) => { clock += ms; C.tick(); await settle(); C.tick(); await settle(); };

// ---- first run: nothing saved yet ----
sessions = [session("a", "Windows", "Discord Client", "Oslo, Norway"), session("b", "Android", "Discord Android", "Oslo, Norway")];
let { C } = await start();
await wait(C, 29_000);
check("first run: no check before 30 s", requests, []);
await wait(C, 1_000);
check("first run: one startup check, backgroundCheck off", requests, ["GET /auth/sessions"]);
check("first run: no notifications (the sessions are the baseline)", notes, []);
await wait(C, 1_000);   // DataStore saves 250 ms after a change
check("first run: the sessions are saved", data != null && data.includes('"a"') && data.includes('"b"'), true);
await wait(C, 60 * 60_000);
check("backgroundCheck off: no more checks", requests.length, 1);

// ---- a later start: one new session ----
requests.length = 0;
sessions = [...sessions, session("c", "Linux", "Chrome", "London, United Kingdom")];
({ C } = await start());
await wait(C, 30_000);
check("later start: startup check", requests, ["GET /auth/sessions"]);
check("later start: the new session is notified, as Vencord does", notes, ["BetterSessions: New session:\nLinux · Chrome · London, United Kingdom"]);
await wait(C, 1_000);

// ---- background check on ----
notes.length = 0; requests.length = 0;
stored.set("BetterSessions.backgroundCheck", "true");
stored.set("BetterSessions.checkInterval", "20");
({ C } = await start());
await wait(C, 30_000);
check("backgroundCheck on: startup check, nothing new", [requests.length, notes], [1, []]);
sessions = [...sessions, session("d", "iOS", "Discord iOS", "Paris, France")];
await wait(C, 20 * 60_000);
check("backgroundCheck on: checked again after the interval", requests.length, 2);
check("backgroundCheck on: the new session is notified", notes, ["BetterSessions: New session:\niOS · Discord iOS · Paris, France"]);

// ---- Phoenix's own session list (Settings > Devices) ----
notes.length = 0;
sessions = [...sessions, session("e", "Mac OS X", "Safari", "Rome, Italy")];
C.http("res:GET /auth/sessions", "/auth/sessions", 200, JSON.stringify({ user_sessions: sessions }));
await settle();
check("Phoenix's own list: a new session is notified", notes, ["BetterSessions: New session:\nMac OS X · Safari · Rome, Italy"]);
C.http("res:GET /auth/sessions", "/auth/sessions", 200, JSON.stringify({ user_sessions: sessions }));
await settle();
check("the same list again: nothing more", notes.length, 1);

// ---- every session gone, then a new one: a saved (empty) list is not a first run ----
notes.length = 0;
C.http("res:GET /auth/sessions", "/auth/sessions", 200, JSON.stringify({ user_sessions: [] }));
await settle();
await wait(C, 1_000);
stored.set("BetterSessions.backgroundCheck", "false");
sessions = [session("f", "Windows", "Firefox", "Madrid, Spain")];
({ C } = await start());
await wait(C, 30_000);
check("saved list empty, new session: notified (only a run with nothing saved is the baseline)", notes, ["BetterSessions: New session:\nWindows · Firefox · Madrid, Spain"]);

// ---- an account switch, without a restart
const PATH = "/auth/sessions", ROUTE = "GET /auth/sessions";
const NAMED = "BetterSessions_savedSessions_";
const savedOf = id => {   // [id_hash, name] of the account's saved list
    const list = JSON.parse(data)?.VencordStore?.[NAMED + id];
    return list ? list.v.map(([hash, x]) => [hash, x.name]) : null;
};
const login = async (id, own) => {
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: `u${id}` }, guilds: [], auth_session_id_hash: own } }));
    await settle();
};
const phoenixAsks = () => C.http(`req:${ROUTE}`, PATH, 0, "");
const phoenixGets = async list => { C.http(`res:${ROUTE}`, PATH, 200, JSON.stringify({ user_sessions: list })); await settle(); };
const save = () => wait(C, 1_000);
const A = [session("a1", "Windows", "Discord Client", "Oslo, Norway"), session("a2", "iOS", "Discord iOS", "Oslo, Norway")];
const B = [session("b1", "Windows", "Discord Client", "Rome, Italy"), session("b2", "Linux", "Chrome", "Rome, Italy")];
const map = list => ({ __cinderType: "Map", v: list.map(([hash, name]) => [hash, { name, isNew: false }]) });
const restart = async () => {
    held = false;
    waiting = null;
    data = JSON.stringify({ VencordStore: { [`${NAMED}1`]: map([["a1", "my PC"], ["a2", ""]]), [`${NAMED}2`]: map([["b1", "office"], ["b2", ""]]) } });
    sessions = A;
    ({ C } = await start());
    await wait(C, 30_000);
    notes.length = requests.length = 0;
};

await restart();
await login("1", "a1");
await wait(C, 60_000);
check("the same account connects again: no new check", requests, []);
await login("2", "b1");
sessions = B;
await wait(C, 29_000);
check("another account: not checked before 30 s", requests, []);
await wait(C, 1_000);
await save();
check("then its sessions are checked against its own list: nothing new", [requests.length, notes], [1, []]);
check("each account keeps its own list, with the names", [savedOf("1"), savedOf("2")], [[["a1", "my PC"], ["a2", ""]], [["b1", "office"], ["b2", ""]]]);
await phoenixGets([...B, session("b3", "iOS", "Discord iOS", "Paris, France")]);
check("a session that is new for this account: notified", notes, ["BetterSessions: New session:\niOS · Discord iOS · Paris, France"]);
await login("1", "a1");
sessions = A;
notes.length = 0;
await wait(C, 30_000);
await save();
check("back to the first one: nothing new, its list as it was", [notes, savedOf("1")], [[], [["a1", "my PC"], ["a2", ""]]]);

// Signing in makes a session: it is new to the account's list, but not news.
await restart();
await login("2", "b9");
sessions = [...B, session("b9", "Windows", "Discord Client", "Oslo, Norway")];
await wait(C, 30_000);
await save();
check("the session of the switch itself isn't notified", [notes, savedOf("2").map(x => x[0])], [[], ["b1", "b2", "b9"]]);
sessions = [...sessions, session("b10", "Linux", "Firefox", "Bern, Switzerland")];
await phoenixGets(sessions);
check("another one is", notes, ["BetterSessions: New session:\nLinux · Firefox · Bern, Switzerland"]);

// An account without a saved list.
await restart();
await login("3", "c1");
sessions = [session("c1", "Windows", "Discord Client", "Oslo, Norway"), session("c2", "Linux", "Chrome", "Oslo, Norway")];
await wait(C, 30_000);
await save();
check("an account seen for the first time: its list is the baseline", [notes, savedOf("3")], [[], [["c1", ""], ["c2", ""]]]);

// Lists asked for before the switch.
await restart();
phoenixAsks();
await login("2", "b1");
await phoenixGets(A);
await save();
check("Phoenix's list of the first account comes late: dropped", [notes, savedOf("2")], [[], [["b1", "office"], ["b2", ""]]]);
phoenixAsks();
await phoenixGets([...B, session("b4", "Linux", "Safari", "Bern, Switzerland")]);
check("the next list counts", notes.length, 1);
await restart();
phoenixAsks();
await login("2", "b1");
phoenixAsks();
await phoenixGets(B);
await phoenixGets(A);
await save();
check("both accounts' lists on their way: neither counts", [notes, savedOf("2")], [[], [["b1", "office"], ["b2", ""]]]);

stored.set("BetterSessions.backgroundCheck", "true");
await restart();
waiting = [];
await wait(C, 20 * 60_000);
check("a background check is on its way", waiting.length, 1);
await login("2", "b1");
waiting[0](A);
await settle();
await save();
check("its answer comes after the switch: dropped", [notes, savedOf("2")], [[], [["b1", "office"], ["b2", ""]]]);
stored.set("BetterSessions.backgroundCheck", "false");

// The second account signs in: its lists can come before its READY.
const signIn = () => C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t" } }));
await restart();
signIn();
phoenixAsks();
await phoenixGets(B);
await save();
check("a list that comes while the second account signs in isn't saved as the first one's", [notes, savedOf("1")], [[], [["a1", "my PC"], ["a2", ""]]]);
await phoenixGets(B);
await save();
check("nor one whose request wasn't seen", [notes, savedOf("1")], [[], [["a1", "my PC"], ["a2", ""]]]);
phoenixAsks();
await login("2", "b1");
await phoenixGets([...B, session("b5", "Linux", "Edge", "Bern, Switzerland")]);
await save();
check("nor one asked for then and answered after the READY: whose it is isn't clear", [notes, savedOf("1"), savedOf("2")],
    [[], [["a1", "my PC"], ["a2", ""]], [["b1", "office"], ["b2", ""]]]);

stored.set("BetterSessions.backgroundCheck", "true");
await restart();
waiting = [];
await wait(C, 20 * 60_000);
signIn();
waiting[0](B);
await settle();
await save();
check("the plugin's own check, answered while somebody signs in: dropped", [waiting.length, notes, savedOf("1")], [1, [], [["a1", "my PC"], ["a2", ""]]]);
await wait(C, 20 * 60_000);
check("and none is sent then", waiting.length, 1);
stored.set("BetterSessions.backgroundCheck", "false");

// A session of the first account goes on after the second one's READY: the stores still have the second.
await restart();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "u1" }, session_id: "s1", guilds: [] } }));
await login("2", "b1");
C.intercept("send:6", JSON.stringify({ op: 6, d: { token: "t", session_id: "s1", seq: 1 } }));
C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }));
phoenixAsks();
await phoenixGets(A);
await save();
check("the other account's session is resumed: its list isn't saved as the second one's", [notes, savedOf("2")], [[], [["b1", "office"], ["b2", ""]]]);

// The connection is resumed and Cinder didn't see the resume being sent: with one account the check goes on.
stored.set("BetterSessions.backgroundCheck", "true");
await restart();
C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }));
sessions = [...A, session("a3", "Linux", "Opera", "Bern, Switzerland")];
await wait(C, 20 * 60_000);
await save();
check("one account, resumed: checked as before", [requests.length, notes, savedOf("1").map(x => x[0])],
    [1, ["BetterSessions: New session:\nLinux · Opera · Bern, Switzerland"], ["a1", "a2", "a3"]]);
stored.set("BetterSessions.backgroundCheck", "false");

// Not sure whose answers Discord gives.
await restart();
held = true;
await login("2", "b1");
await wait(C, 30_000);
await phoenixGets(A);
await save();
check("two accounts: nothing asked, no list counts", [requests, notes, savedOf("2")], [[], [], [["b1", "office"], ["b2", ""]]]);
held = false;
sessions = B;
await wait(C, 30_000);
check("sure again: checked", [requests.length, notes], [1, []]);

// ---- the background check follows its settings at once, and nothing goes on after a stop
let S;
stored.set("BetterSessions.backgroundCheck", "true");
await restart();
({ C, BetterSessions: S } = await start());
await wait(C, 30_000);
requests.length = 0;
S.settings.store.backgroundCheck = false;
await wait(C, 20 * 60_000);
check("switched off while running: no more checks", requests, []);
S.settings.store.checkInterval = 5;
S.settings.store.backgroundCheck = true;
await wait(C, 5 * 60_000);
check("switched on, with another interval: checked after it", requests.length, 1);
S.settings.store.backgroundCheck = false;
S.settings.store.checkInterval = 20;
sessions = [...A, session("a4", "Linux", "Late", "Bern, Switzerland")];
({ C } = await start());
notes.length = 0;
waiting = [];
await wait(C, 30_000);
enabled = false; C.sync();
for (const answer of waiting) answer();
await settle();
check("a check answered after the plugin was turned off: nothing said", [waiting.length > 0, notes], [true, []]);
enabled = true; waiting = null;


// The Devices page and the background check can finish in either order.
const added = session("a3", "Linux", "Browser", "Here"), later = session("a4", "Other", "Client", "There");
const ids = () => savedOf("1").map(([id]) => id);
const page = async list => { phoenixAsks(); await phoenixGets(list); };
stored.set("BetterSessions.backgroundCheck", "true");
await restart();
waiting = [];
await wait(C, 20 * 60_000);
await page([...A, added]);
waiting.shift()(A); await settle();
check("a late poll cannot drop a new device", ids(), ["a1", "a2", "a3"]);
await page([...A, added]);
check("the Devices list never repeats that alert", notes.length, 1);

await wait(C, 20 * 60_000); await wait(C, 20 * 60_000);
waiting.pop()([added]); await settle();
waiting.shift()([...A, later]); await settle();
check("an older poll still announces an unknown device once", [ids(), notes.length], [["a3", "a4"], 2]);
await page([added]); await page([...A, added, later]);
check("a removed device stays known for this login", notes.length, 2);

phoenixAsks(); phoenixAsks();
await phoenixGets([added]); await phoenixGets([later]);
check("overlapping Devices lists cannot prune", ids().sort(), ["a1", "a2", "a3", "a4"]);
await phoenixGets([added]);
check("an unpaired answer cannot prune either", ids().sort(), ["a1", "a2", "a3", "a4"]);
await page([added]);
check("the next unambiguous list can prune", ids(), ["a3"]);
stored.set("BetterSessions.backgroundCheck", "false");

// Even the fast path through the cached list yields before it can notify.
await restart();
const inFlight = phoenixGets([...A, added]);
await login("2", "b1"); await inFlight;
check("a switch during a cached read leaves the old list alone", [notes, ids()], [[], ["a1", "a2"]]);
await restart();
const uncertain = phoenixGets([...A, added]);
held = true; await uncertain; held = false;
check("two accounts during a cached read suppress the alert", [notes, ids()], [[], ["a1", "a2"]]);
await page([...A, added]);
check("reported once ownership is certain", notes.length, 1);

// The first complete success alone establishes a quiet baseline.
await restart();
await login("3", "c1");
for (const [status, list] of [[206, [added]], [200, [{}]]]) {
    phoenixAsks();
    C.http(`res:${ROUTE}`, PATH, status, JSON.stringify({ user_sessions: list }));
    await settle();
    check("incomplete list is no baseline", [savedOf("3"), notes], [null, []]);
}
await page([added, later]);
check("first complete list is silent", [savedOf("3"), notes], [[["a3", ""], ["a4", ""]], []]);

await restart();
failSave = true;
await page([...A, added]);
failSave = false;
check("a failed save does not lose the alert", [notes.length, ids()], [1, ["a1", "a2"]]);
await page([...A, added]);
check("a retry saves without repeating it", [notes.length, ids()], [1, ["a1", "a2", "a3"]]);

await restart();
duringNotice = () => { enabled = false; C.sync(); };
await page([...A, added, later]);
duringNotice = null;
check("stop during an alert leaves the list unsaved", [notes.length, ids()], [1, ["a1", "a2"]]);
enabled = true; C.sync();
await page([...A, added, later]);
check("restart may repeat an interrupted alert but loses neither", [notes.length, ids()], [3, ["a1", "a2", "a3", "a4"]]);

// ---- the list of devices in the plugin's settings
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const slot = name => JSON.parse([...slots].filter(([k, v]) => k.startsWith(name) && v && v !== "null").at(-1)?.[1] ?? "null");
const panel = () => slot("setting:BetterSessions:devices"), dialog = () => slot("modal");
const turn = async () => { for (let i = 0; i < 5; i++) { clock += 300; C.tick(); await settle(); } };
const press = async (tree, label, nth = 0) => {
    const hit = nodes(tree).filter(n => n.click && text(n).trim() === label)[nth];
    if (!hit) throw new Error(`no "${label}" in: ${text(tree)}`);
    C.uiClick(hit.click, 0); await turn();
};
const open = async () => { C.settingsExpanded("BetterSessions", true); await turn(); };
const close = async () => { C.settingsExpanded("BetterSessions", false); await turn(); };
const isNew = id => JSON.parse(data).VencordStore[`${NAMED}1`].v.find(([hash]) => hash === id)?.[1].isNew;
await restart();
sessions = [...A, added];
await open();
check("opening the list asks for the devices once", requests, ["GET /auth/sessions"]);
check("a name of your own has Vencord's star", text(panel()).includes("my PC*"), true);
check("without one: system and client", text(panel()).includes("iOS · Discord iOS"), true);
const used = new Date("2026-12-18T00:00:00Z");
check("the exact time of the last use", text(panel()).includes(`${used.getMonth() + 1}/${used.getDate()}/2026 `), true);
check("a device seen for the first time is NEW, the others aren't", text(panel()).split("NEW").length - 1, 1);
await save();
check("... and saved as new", isNew("a3"), true);

await press(panel(), "Rename", 1);
const field = () => nodes(dialog()).find(n => n.t === "input");
check("the dialog starts empty, with the default name as a hint", [field().value ?? "", field().placeholder ?? field().ph], ["", "iOS · Discord iOS"]);
C.uiInput(field().id, "phone"); await turn();
await press(dialog(), "Save");
await save();
check("the name is saved and shown", [savedOf("1"), text(panel()).includes("phone*")], [[["a1", "my PC"], ["a2", "phone"], ["a3", ""]], true]);

await press(panel(), "Rename", 0);
await press(dialog(), "Reset Name");
await press(dialog(), "Cancel");
await save();
check("Cancel changes nothing", savedOf("1")[0], ["a1", "my PC"]);
await press(panel(), "Rename", 0);
await press(dialog(), "Reset Name");
await press(dialog(), "Save");
await save();
check("Reset Name brings the default name back", [savedOf("1")[0], text(panel()).includes("Windows · Discord Client")], [["a1", ""], true]);

await close();
await save();
check("closing the list: nothing is new any more, the names stay", [isNew("a3"), savedOf("1")[1]], [false, ["a2", "phone"]]);

await open();
sessions = B;
await press(panel(), "Rename", 1);
C.uiInput(field().id, "not yours"); await turn();
await login("2", "b1");
await press(dialog(), "Save");
await save();
check("a name typed before an account switch goes to neither account", [savedOf("1")[1], savedOf("2")], [["a2", "phone"], [["b1", "office"], ["b2", ""]]]);
check("... and says so", toasts.at(-1), "The name could not be saved.");
await turn();
check("the open list is the new account's", [text(panel()).includes("office*"), text(panel()).includes("phone*")], [true, false]);
check("the device it runs on is named so, once", [text(panel()).includes("Rome, Italy · This device"), text(panel()).split("This device").length - 1], [true, 1]);
await login("2", "b2"); await turn();
check("... and is the first, whatever Discord's order", text(panel()).indexOf("Linux · Chrome") < text(panel()).indexOf("office*"), true);
await close();

done();
