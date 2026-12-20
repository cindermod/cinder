// Node test: SpotifyCrack's keepSpotifyActivityOnIdle on Phoenix: only a log of what each presence
// Phoenix sends carries (activity types and names, never details or ids), and once whether Phoenix
// kept the Spotify activity when it went idle by itself. What goes out is never changed.
// Run: node runtime/test/spotifycrack_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map();
const logs = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, log: (level, msg) => logs.push(`${level} ${msg}`),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin, summary } = await bundle("plugins/spotifyCrack/index.ts");
C.sync();
await new Promise(r => setImmediate(r));
logs.length = 0;   // ("plugin started")

const SPOTIFY = { type: 2, name: "Spotify", details: "Secret Song", state: "Some Artist", sync_id: "4uLU6hMCjMI75M1A2tKUQC", party: { id: "spotify:123" }, assets: { large_image: "spotify:ab67" } };
const CUSTOM = { type: 4, name: "Custom Status", state: "my private status text" };
const GAME = { type: 0, name: "osu!" };
const AWAY = 1765000000000;
// Phoenix sends an op 3: whether it went out changed ("same" when not).
const op3 = (status, activities, since = 0, afk = false) =>
    C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since, activities, afk } })) || "same";
const identify = (status, activities) =>
    C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "secret-token", presence: { status, since: 0, activities, afk: false } } })) || "same";
const fresh = () => logs.splice(0);

check("summary: types and names only", summary({ status: "idle", since: AWAY, afk: true, activities: [SPOTIFY, CUSTOM, GAME] }),
    `status idle (auto idle), afk true, activities [2 "Spotify", 4 "Custom Status", 0 "osu!"]`);
check("summary: odd shapes don't throw", [summary(null), summary({ status: "online", activities: [null, { type: "x", name: "a".repeat(60) }] })],
    ["status undefined, afk false, activities []", `status online, afk false, activities [? ?, ? "${"a".repeat(40)}..."]`]);

check("setting off (the default): nothing logged, nothing changed", [op3("online", [SPOTIFY]), op3("idle", [], AWAY, true), fresh()], ["same", "same", []]);

Plugin.settings.store.keepSpotifyActivityOnIdle = true;
check("on: each presence logged at debug, nothing changed", [identify("online", [SPOTIFY]), op3("online", [SPOTIFY, CUSTOM]), fresh()],
    ["same", "same", [`debug [SpotifyCrack] presence sent: status online, afk false, activities [2 "Spotify"]`,
        `debug [SpotifyCrack] presence sent: status online, afk false, activities [2 "Spotify", 4 "Custom Status"]`]]);
ok("no token, song, artist, status text or ids in the log", !logs.concat(fresh()).some(l => /secret|Secret Song|Some Artist|private|4uLU6|spotify:/.test(l)));

op3("idle", [CUSTOM]);   // a picked idle is not Phoenix going idle
check("a picked idle without Spotify: no verdict", fresh().filter(l => l.startsWith("info")), []);
op3("online", [GAME]); op3("idle", [GAME], AWAY, true);
check("going idle with no Spotify playing: no verdict", fresh().filter(l => l.startsWith("info")), []);
op3("online", [SPOTIFY]);
check("Phoenix goes idle and keeps it: said once", [op3("idle", [SPOTIFY], AWAY, true), fresh().filter(l => l.startsWith("info"))],
    ["same", ["info [SpotifyCrack] Phoenix kept your Spotify activity when it went idle (keepSpotifyActivityOnIdle is its own behaviour; logged once)"]]);
op3("idle", [CUSTOM], AWAY, true);   // the song ended while idle: Phoenix's next idle presence has none
check("a later presence while still idle is not 'going idle'", fresh().filter(l => l.startsWith("info")), []);
op3("online", [SPOTIFY]); op3("idle", [SPOTIFY], AWAY, true);
check("kept again: only once", fresh().filter(l => l.startsWith("info")), []);
op3("online", [SPOTIFY]);
check("goes idle and drops it: said once", [op3("idle", [CUSTOM], AWAY, true), fresh().filter(l => l.startsWith("info"))],
    ["same", ["info [SpotifyCrack] Phoenix dropped your Spotify activity when it went idle (logged once)"]]);
op3("online", [SPOTIFY]); op3("idle", [], AWAY, true);
check("dropped again: only once", fresh().filter(l => l.startsWith("info")), []);
done();
