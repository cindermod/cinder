// Node test: what a plugin hides is hidden in both commands that carry a presence, IDENTIFY (every new session: the start,
// another account, a connection that couldn't be resumed) and the presence update.
// Run: node runtime/test/outgoing_presence_test.mjs (needs npm install in runtime/tools).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), enabled = new Set(), toasts = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => enabled.has(name),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    toast: text => { toasts.push(text); return true; },
}, { allowErrors: /(gateway send:[23]|IgnoreActivities start\w*).*Error/ }   /* (the log has no text of an error) */);
// (before the others: it takes the game out in place and says nothing)
C.definePlugin({ name: "First", description: "d", authors: [], gatewaySend: { PRESENCE_UPDATE(d) { d.activities = d.activities.filter(a => a.type !== 0); } } });
const [{ default: Toggle }, { default: Ignore }] = await bundle(["plugins/gameActivityToggle", "plugins/ignoreActivities"]);
const Ordinary = C.definePlugin({ name: "Ordinary", description: "d", authors: [], gatewaySend: {} });

const game = { type: 0, name: "Game" }, music = { type: 2, name: "Spotify" }, custom = { type: 4, name: "Custom Status" };
const presence = { status: "online", since: 0, activities: [custom, game, music], afk: false };
const names = d => d.activities.map(a => a.name);
// What goes out in IDENTIFY and in a presence update.
function sent() {
    const one = JSON.stringify({ op: 2, d: { token: "secret", presence } }), two = JSON.stringify({ op: 3, d: presence });
    const a = JSON.parse(C.intercept("send:2", one) || one), b = JSON.parse(C.intercept("send:3", two) || two);
    return [names(a.d.presence), names(b.d), a.d.token];
}
const all = ["Custom Status", "Game", "Spotify"];
const only = name => { enabled.clear(); if (name) enabled.add(name); C.sync(); };

only(null);
check("no plugin: as it is", sent(), [all, all, "secret"]);
only("GameActivityToggle");
check("GameActivityToggle, both shown: as it is", sent(), [all, all, "secret"]);
Toggle.settings.store.showCurrentGame = false;
check("the game off: in both", sent(), [["Custom Status", "Spotify"], ["Custom Status", "Spotify"], "secret"]);
Toggle.settings.store.showSpotify = false;
check("Spotify too", sent(), [["Custom Status"], ["Custom Status"], "secret"]);
only("IgnoreActivities");
Ignore.settings.store.ignorePlaying = true;
check("IgnoreActivities, games: in both", sent(), [["Custom Status", "Spotify"], ["Custom Status", "Spotify"], "secret"]);

// A plugin that protects the presence, is on and couldn't check it: the core is told to leave the activities out.
const hold = type => { const r = C.intercept(type, JSON.stringify(type === "send:2" ? { op: 2, d: { token: "secret", presence } } : { op: 3, d: presence })); return r.startsWith("HOLD") ? ["HOLD", r.slice(4) && JSON.parse(r.slice(4)).d.token] : r; };
only(null);
enabled.add("IgnoreActivities");   // on, but not started yet (no sync)
check("the only one hasn't started: held, though nothing looked at it", [hold("send:2"), hold("send:3")], [["HOLD", ""], ["HOLD", ""]]);
C.sync();
check("both say so to the core", JSON.parse(C.describe()).filter(p => p.protects).map(p => p.name).sort(), ["GameActivityToggle", "IgnoreActivities"]);
enabled.add("GameActivityToggle");   // on, but not started yet (no sync)
check("one hasn't started: held, with the other's changes and the token in place", [hold("send:2"), hold("send:3")[0]], [["HOLD", "secret"], "HOLD"]);
C.presenceHeld(); C.presenceHeld();
check("said once, with its name", toasts.map(t => /no activity of yours yet: GameActivityToggle wasn't ready to check it/.test(t)), [true]);
C.presenceUnchecked();
check("one that went out unchecked is said too", /couldn't check your activity this time, so others may see it/.test(toasts[1]), true);
C.sync();
check("started: not held", hold("send:3").startsWith?.("{"), true);
const real = Ignore.gatewaySend.PRESENCE_UPDATE;
Ignore.gatewaySend.PRESENCE_UPDATE = () => { throw new Error("boom"); };
check("one fails: held", hold("send:3")[0], "HOLD");
Ignore.gatewaySend.PRESENCE_UPDATE = d => ({ ...d, n: 1n });
check("one makes something that can't be sent: held", hold("send:3")[0], "HOLD");
Ignore.gatewaySend.PRESENCE_UPDATE = () => () => { };
check("or no presence at all: held", hold("send:3")[0], "HOLD");
// Only a presence, or nothing at all, is an answer.
const says = answer => { Ignore.gatewaySend.PRESENCE_UPDATE = () => answer; return hold("send:3")[0]; }, wrong = { null: null, false: false, true: true, "a number": 7, "a text": "x", "a list": [], "an empty object": {},
    "a promise": Promise.resolve(presence), "activities that are no list": { ...presence, activities: "Game" }, "something that hides itself": { toJSON() { } }, "something that throws": { get status() { throw new Error("boom"); } } };
check("any other answer: held", Object.keys(wrong).filter(k => says(wrong[k]) !== "HOLD"), []);
const login = Ignore.gatewaySend.IDENTIFY, saysAtLogin = f => { Ignore.gatewaySend.IDENTIFY = f; const r = C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "secret", presence } })); return [r.startsWith("HOLD"), r === "HOLD" || JSON.parse(r.slice(4)).d.token === "secret"]; };
check("at the login too, and the token isn't lost with it", [() => null, () => false, () => [], () => ({}), () => ({ presence }), d => ({ ...d, presence: null }), d => ({ ...d, presence: 1 })].map(f => saysAtLogin(f)), Array(7).fill([true, true]));
Ignore.gatewaySend.IDENTIFY = login;
Ignore.gatewaySend.PRESENCE_UPDATE = d => { d.activities = []; };
check("changed in place, without an answer: that is what goes out", names(JSON.parse(C.intercept("send:3", JSON.stringify({ op: 3, d: presence }))).d), []);
Ignore.gatewaySend.PRESENCE_UPDATE = real;
only(null);
Ignore.start = () => { throw new Error("boom"); };
enabled.add("IgnoreActivities"); C.sync();
check("its start failed: held", [hold("send:2"), hold("send:3")], [["HOLD", ""], ["HOLD", ""]]);
delete Ignore.start;
only(null);
toasts.length = 0; C.presenceUnchecked();
check("none of them on: nothing to say", toasts, []);
only("GameActivityToggle");
check("a plugin that is off doesn't count", hold("send:3").startsWith?.("{"), true);
Ordinary.gatewaySend = { PRESENCE_UPDATE() { throw new Error("boom"); } };
enabled.add("Ordinary"); C.sync();
const after = () => { const r = C.intercept("send:3", JSON.stringify({ op: 3, d: presence })); return r && !r.startsWith("HOLD") ? names(JSON.parse(r).d) : r.slice(0, 4); };
check("nor one that protects nothing: what was hidden before it stays hidden", after(), ["Custom Status"]);
Ordinary.gatewaySend = { PRESENCE_UPDATE: d => ({ ...d, n: 1n }) };
check("the same when its answer can't be sent", after(), ["Custom Status"]);
Ordinary.gatewaySend = { PRESENCE_UPDATE: () => null };
check("or it says null: as before, only its own answer doesn't count", after(), ["Custom Status"]);
Ordinary.gatewaySend = { PRESENCE_UPDATE() { throw new Error("boom"); } };
presence.fill = "x".repeat(1 << 19);
check("the same in a very big one", after(), ["Custom Status"]);
delete presence.fill;
Ordinary.gatewaySend = {};
only("IgnoreActivities"); enabled.add("First"); C.sync();
check("one before it hid the game in place, so it saw none: what it saw goes out", after(), ["Custom Status", "Spotify"]);
check("other commands are never held", C.intercept("send:4", JSON.stringify({ op: 4, d: {} })), "");
// protects: a list of words, as phones want it, or a text. Anything else is a mistake that is told, and counts all the same.
{
    const said = [], error = console.error;
    console.error = (...a) => { said.push(a.join(" ")); };
    let n = 0;
    const tried = v => {
        said.length = 0;
        const { name } = C.definePlugin({ name: `Kind${++n}`, description: "d", authors: [], protects: v, gatewaySend: { PRESENCE_UPDATE() { }, IDENTIFY() { } } });
        enabled.clear(); enabled.add(name);
        const [holds] = hold("send:3");   // (on, not started)
        return [C.protects(name), holds === "HOLD", said.length];
    };
    check("words, one and several, and a text", [["activities"], ["file names", "typing"], "my secrets", "activities"].map(tried),
        [["what you play or listen to", true, 0], ["file names, that you are typing", true, 0], ["my secrets", true, 0], ["what you play or listen to", true, 0]]);
    check("nothing", [undefined, null, false].map(tried), [["", false, 0], ["", false, 0], ["", false, 0]]);
    check("mistakes: told, and held", [[], 7, true, {}, "", ["activity"], [7]].map(tried),
        [["something", true, 1], ["something", true, 1], ["something", true, 1], ["something", true, 1], ["something", true, 1], ["activity", true, 1], ["something", true, 1]]);
    console.error = error;
}
// core/js.cpp has their names for a login that comes before the plugins are loaded.
const here = new URL("..", import.meta.url);
const named = [.../kPresenceGuards\[\] = \{([^}]*)\}/.exec(readFileSync(new URL("core/js.cpp", here), "utf8"))[1].matchAll(/"(\w+)"/g)].map(m => m[1]).sort();
const theirs = [];
for (const dir of readdirSync(new URL("plugins/", here), { withFileTypes: true })) for (const file of ["index.ts", "index.tsx"]) {
    const path = new URL(`plugins/${dir.name}/${file}`, here);
    if (!dir.isDirectory() || !existsSync(path)) continue;
    const text = readFileSync(path, "utf8"), sends = /\n    gatewaySend: \{[^]*?\n    \},/.exec(text)?.[0] ?? "";
    if (/\n    protects: \[?"/.test(text) && /IDENTIFY|PRESENCE_UPDATE/.test(sends)) theirs.push(/\n    name: "(\w+)"/.exec(text)[1]);
}
check("the core knows the plugins that protect a presence by name", named, theirs.sort());
done();
