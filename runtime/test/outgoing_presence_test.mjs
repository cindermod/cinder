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
}, { allowErrors: /(gateway send:3|IgnoreActivities start\w*).*Error/ }   /* (the log has no text of an error) */);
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
Ordinary.gatewaySend = { PRESENCE_UPDATE() { throw new Error("boom"); } };
presence.fill = "x".repeat(1 << 19);
check("a very big one, where a failure takes back what was hidden too: held", after(), "HOLD");
delete presence.fill;
check("other commands are never held", C.intercept("send:4", JSON.stringify({ op: 4, d: {} })), "");
// core/js.cpp has their names for a login that comes before the plugins are loaded.
const here = new URL("..", import.meta.url);
const named = [.../kPresenceGuards\[\] = \{([^}]*)\}/.exec(readFileSync(new URL("core/js.cpp", here), "utf8"))[1].matchAll(/"(\w+)"/g)].map(m => m[1]).sort();
const theirs = [];
for (const dir of readdirSync(new URL("plugins/", here), { withFileTypes: true })) for (const file of ["index.ts", "index.tsx"]) {
    const path = new URL(`plugins/${dir.name}/${file}`, here);
    if (!dir.isDirectory() || !existsSync(path)) continue;
    const text = readFileSync(path, "utf8"), sends = /\n    gatewaySend: \{[^]*?\n    \},/.exec(text)?.[0] ?? "";
    if (/\n    protects: "/.test(text) && /IDENTIFY|PRESENCE_UPDATE/.test(sends)) theirs.push(/\n    name: "(\w+)"/.exec(text)[1]);
}
check("the core knows the plugins that protect a presence by name", named, theirs.sort());
done();
