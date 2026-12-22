// Node test: what a plugin hides is hidden in both commands that carry a presence, IDENTIFY (every new session: the start,
// another account, a connection that couldn't be resumed) and the presence update.
// Run: node runtime/test/outgoing_presence_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), enabled = new Set();
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => enabled.has(name),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const [{ default: Toggle }, { default: Ignore }] = await bundle(["plugins/gameActivityToggle", "plugins/ignoreActivities"]);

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
done();
