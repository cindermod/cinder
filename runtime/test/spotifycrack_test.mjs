// Node test: SpotifyCrack's keepSpotifyActivityOnIdle on Phoenix: only a log of what each presence
// Phoenix sends carries (status, afk, activity type numbers, whether one is Spotify: nothing anyone
// named), and once a session whether Phoenix kept the Spotify activity when it went idle by
// itself. What goes out is never changed.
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
const GAME = { type: 0, name: "ada@example.test's app", details: "private details" };
const AWAY = 1765000000000;
// Phoenix sends an op 3: whether it went out changed ("same" when not).
const op3 = (status, activities, since = 0, afk = false) =>
    C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since, activities, afk } })) || "same";
const identify = (status, activities, since = 0, afk = false) =>
    C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "secret-token", presence: { status, since, activities, afk } } })) || "same";
const fresh = () => logs.splice(0);

ok("the description doesn't promise what isn't on Cinder", !/listen along|continue playing/i.test(Plugin.description) && /log whether Phoenix keeps/.test(Plugin.description));
check("summary: fixed words and numbers only", summary({ status: "idle", since: AWAY, afk: true, activities: [SPOTIFY, CUSTOM, GAME] }),
    "status idle (auto idle), afk true, activity types [2, 4, 0], spotify true");
check("summary: odd shapes don't throw, and print nothing of theirs", [summary(null), summary({ status: "ada@example.test", activities: [null, { type: "x" }, { type: 1.5 }, { type: 1e9 }] })],
    ["status other, afk false, activity types [], spotify false", "status other, afk false, activity types [?, ?, ?, ?], spotify false"]);

check("setting off (the default): nothing logged, nothing changed", [op3("online", [SPOTIFY]), op3("idle", [], AWAY, true), fresh()], ["same", "same", []]);

Plugin.settings.store.keepSpotifyActivityOnIdle = true;
const seen = [identify("online", [SPOTIFY]), op3("online", [SPOTIFY, CUSTOM, GAME]), fresh()];
check("on: each presence logged at debug, nothing changed", seen, ["same", "same", [
    "debug [SpotifyCrack] presence at connect: status online, afk false, activity types [2], spotify true",
    "debug [SpotifyCrack] presence sent: status online, afk false, activity types [2, 4, 0], spotify true"]]);
ok("no token, song, artist, game name, status text or ids in those lines", seen[2].length === 2 && !seen[2].some(l => /secret|Secret|Some Artist|ada@|example|private|Custom Status|4uLU6|spotify:|123/.test(l)), JSON.stringify(seen[2]));

op3("idle", [CUSTOM]);   // a picked idle is not Phoenix going idle
check("a picked idle without Spotify: no verdict", fresh().filter(l => l.startsWith("info")), []);
op3("online", [GAME]); op3("idle", [GAME], AWAY, true);
check("going idle with no Spotify playing: no verdict", fresh().filter(l => l.startsWith("info")), []);
op3("online", [SPOTIFY]);
check("Phoenix goes idle and keeps it: said once", [op3("idle", [SPOTIFY], AWAY, true), fresh().filter(l => l.startsWith("info"))],
    ["same", ["info [SpotifyCrack] Phoenix kept your Spotify activity when it went idle (keepSpotifyActivityOnIdle is its own behaviour; logged once a session)"]]);
op3("idle", [CUSTOM], AWAY, true);   // the song ended while idle: Phoenix's next idle presence has none
check("a later presence while still idle is not 'going idle'", fresh().filter(l => l.startsWith("info")), []);
op3("online", [SPOTIFY]); op3("idle", [SPOTIFY], AWAY, true);
check("kept again: only once", fresh().filter(l => l.startsWith("info")), []);
op3("online", [SPOTIFY]);
check("goes idle and drops it: said once", [op3("idle", [CUSTOM], AWAY, true), fresh().filter(l => l.startsWith("info"))],
    ["same", ["info [SpotifyCrack] Phoenix dropped your Spotify activity when it went idle (logged once a session)"]]);
op3("online", [SPOTIFY]); op3("idle", [], AWAY, true);
check("dropped again: only once", fresh().filter(l => l.startsWith("info")), []);
// A new gateway session (IDENTIFY) is a baseline: idle at connect after Spotify in the session
// before is not "Phoenix dropped it", and each session gives its verdicts again.
op3("online", [SPOTIFY]);
check("reconnect while away, no Spotify at connect: no verdict", [identify("idle", [], AWAY, true), fresh().filter(l => l.startsWith("info"))], ["same", []]);
op3("online", [SPOTIFY]);
// Astra's (hub 813): an IDENTIFY with no presence in it is a new session too.
op3("online", [SPOTIFY]);
C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "secret-token" } }));
check("IDENTIFY without a presence, then Phoenix idle without Spotify: no verdict", [op3("idle", [], AWAY, true), fresh().filter(l => l.startsWith("info"))], ["same", []]);
op3("online", [SPOTIFY]);
check("a new session gives its verdict again", [op3("idle", [CUSTOM], AWAY, true), fresh().filter(l => l.startsWith("info"))],
    ["same", ["info [SpotifyCrack] Phoenix dropped your Spotify activity when it went idle (logged once a session)"]]);
done();
