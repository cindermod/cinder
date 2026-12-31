// Node test: ShowConnections' message menu through the real cinder.js: connections from a profile
// Phoenix loaded, labelled and opened as Discord's platforms module does (getPlatformUserUrl), or
// copied when a platform has no link. After an account switch nothing of the first account is left. Run: node runtime/test/showconnections_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000, held = false, enabled = true;
const rest = [], notes = [];
const stored = new Map(), opened = [], copied = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled, changesHeld: () => held,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => { rest.push({ id, url }); return true; }, notify: (title, body) => { notes.push(body); }, appFocused: () => true,
    openUrl: url => { opened.push(url); return true; }, copy: text => { copied.push(text); return true; },
});
const { default: Plugin } = await bundle("plugins/showConnections");
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "u1" }, guilds: [] } }));

const accounts = [
    { type: "twitch", id: "t1", name: "some streamer" },
    { type: "youtube", id: "UC_x/y", name: "Chan" },
    { type: "bluesky", id: "did:plc:abc123", name: "me.bsky.social", verified: true },
    { type: "skype", id: "live:me", name: "me" },
    { type: "steam", id: "7656", name: "gamer" },
    { type: "twitter_legacy", id: "1", name: "old_handle" },
    { type: "twitter", id: "2", name: "new_handle" },
    { type: "spotify", id: "sp user", name: "Spot" },
    { type: "roblox", id: "42", name: "rob" },
    { type: "letterboxd", id: "9", name: "film fan" },
    { type: "mastodon", id: "https://mastodon.social/@me", name: "@me@mastodon.social" },
    { type: "domain", id: "example.com", name: "example.com" },
    { type: "amazon-music", id: "a", name: "amz" },
    { type: "battlenet", id: "b", name: "Hero#1234" },
];
C.http("res:GET /users/:id/profile", "/users/8/profile", 200, JSON.stringify({ user: { id: "8" }, connected_accounts: accounts }));
const menu = JSON.parse(C.messageMenu("ShowConnections", JSON.stringify({ id: "5", channel_id: "c", content: "x", author: { id: "8" } })));
const items = menu.add.filter(i => i.label.startsWith("Connections: "));   // submenu items come as "Connections: ..."
check("labels: Discord's platform names", items.map(i => i.label.replace(/^Connections: /, "")), [
    "Twitch: some streamer", "YouTube: Chan", "Bluesky: me.bsky.social \u2713", "Skype: me", "Steam: gamer", "Twitter: old_handle",
    "X: new_handle", "Spotify: Spot", "Roblox: rob", "Letterboxd: film fan", "Mastodon: @me@mastodon.social", "Domain: example.com",
    "Amazon Music: amz", "Battle.net: Hero#1234",
]);
for (const it of items) C.menuAction("ShowConnections", it.id);
check("links: Discord's getPlatformUserUrl", opened, [
    "https://www.twitch.tv/some%20streamer", "https://www.youtube.com/channel/UC_x%2Fy", "https://bsky.app/profile/did:plc:abc123",
    "skype:live%3Ame?userinfo", "https://steamcommunity.com/profiles/7656", "https://twitter.com/old_handle", "https://x.com/new_handle",
    "https://open.spotify.com/user/sp%20user", "https://roblox.com/users/42/profile", "https://letterboxd.com/film%20fan/",
    "https://mastodon.social/@me", "https://example.com/",
]);
check("no link: the name is copied", copied, ["amz", "Hero#1234"]);

// ---- an account switch
const settle = async () => { for (let i = 0; i < 20; i++) { await new Promise(r => setImmediate(r)); now += 50; C.tick(); } };   // (people are looked up half a second apart)
const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: `u${id}` }, guilds: [] } }));
const ROUTE = "GET /users/:id/profile", PROFILE = "/users/8/profile?with_mutual_guilds=true";
const phoenixAsks = () => C.http(`req:${ROUTE}`, PROFILE, 0, "");
const phoenixGets = name => C.http(`res:${ROUTE}`, PROFILE, 200, JSON.stringify({ user: { id: "8" }, connected_accounts: [{ type: "github", id: "1", name }] }));
const entries = () => JSON.parse(C.messageMenu("ShowConnections", JSON.stringify({ id: "5", channel_id: "c", content: "x", author: { id: "8" } }))).add;
const shown = () => entries().map(i => i.label.replace(/^Connections: /, ""));
const LOAD = ["Connections"];   // the item that loads them: nothing is known
const load = async () => { C.menuAction("ShowConnections", entries().find(i => i.label === "Connections").id); await settle(); return rest.findLast(r => /users\/\d/.test(r.url)); };
const answer = (r, status = 200) => globalThis.__cinderRestDone(r.id, status, JSON.stringify({ user: { id: "8" }, connected_accounts: [{ type: "github", id: "1", name: "own" }] }), status === 200 ? "" : "failed");

login("1");
phoenixAsks();
phoenixGets("one");
check("the first account: known", shown(), ["GitHub: one"]);
login("1");
check("the same account connects again: still known", shown(), ["GitHub: one"]);
login("2");
check("another account: forgotten", shown(), LOAD);

phoenixAsks();
login("1");
phoenixGets("two");
check("a profile asked for before the switch: dropped", shown(), LOAD);
phoenixAsks();
phoenixGets("one");
check("one asked for after it counts", shown(), ["GitHub: one"]);
phoenixAsks();
login("2");
phoenixAsks();
phoenixGets("two");
phoenixGets("one");
check("both accounts' answers on their way: neither counts", shown(), LOAD);

phoenixAsks();
login("1");
now += 121_000;
phoenixAsks();
phoenixGets("one");
check("a request that never got an answer holds nothing up after 2 minutes", shown(), ["GitHub: one"]);
login("2");

let own = await load();
login("1");
answer(own);
await settle();
check("the plugin's own request, answered after the switch: not kept, nothing said", [shown(), notes], [LOAD, []]);
own = await load();
login("2");
answer(own, 500);
await settle();
check("... nor that it failed", notes, []);
now += 60_000;   // after no answer Cinder waits a little
own = await load();
answer(own);
await settle();
check("without a switch: kept and shown", [shown(), notes], [["GitHub: own"], ["GitHub: own"]]);

// Somebody signs in, the READY isn't there yet.
const signIn = () => C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t" } }));
notes.length = 0;
login("1");
signIn();
phoenixAsks();
phoenixGets("two");
check("a profile that comes while another account signs in isn't kept", shown(), LOAD);
phoenixGets("two");
check("nor one whose request wasn't seen", shown(), LOAD);
const before = rest.length;
await load();
now += 11_000;
await settle();
check("the plugin asks for none then, and says so", [rest.length - before, notes], [0, ["Could not load this user's profile"]]);
phoenixAsks();
login("1");
phoenixGets("two");
check("one asked for then and answered after the login: not kept", shown(), LOAD);

// An answer that never comes, while the next account goes on asking.
phoenixAsks();
login("2");
const kept = [];
for (let i = 0; i < 4; i++) {
    now += 50_000;
    phoenixAsks();
    phoenixGets("two");
    kept.push(shown()[0] !== LOAD[0]);
}
check("a lost answer holds a path up for 2 minutes, also when requests keep coming", kept, [false, false, true, true]);

// The other account has signed in, but the first one's connection still counts.
now += 121_000;
login("1");
login("2");
held = true;
notes.length = 0;
const sent = rest.length;
await load();
now += 11_000;
await settle();
check("two accounts connected: disabled without a request or a failure notice",
    [entries().find(i => i.label === "Connections").disabled, rest.length - sent, notes], [true, 0, []]);
phoenixAsks();
phoenixGets("one");
check("nor is a profile kept that comes then", shown(), LOAD);
phoenixAsks();
held = false;
phoenixGets("one");
check("nor one asked for then and answered after it", shown(), LOAD);
phoenixAsks();
phoenixGets("two");
check("once only one is connected it is", shown(), ["GitHub: two"]);

// Turned off and on again while the plugin's own request is out.
login("1");
notes.length = 0;
now += 60_000;
own = await load();
for (enabled of [false, true]) C.syncOne("ShowConnections");
answer(own);
await settle();
check("asked for before the plugin was turned off: not kept, nothing said", [shown(), notes], [LOAD, []]);

// Somebody without connections: the entry stays, greyed out.
login("1");
phoenixAsks();
C.http(`res:${ROUTE}`, PROFILE, 200, JSON.stringify({ user: { id: "8" }, connected_accounts: [] }));
check("no connections: said in the menu", entries().map(i => [i.label, i.disabled]), [["No Connected Accounts", true]]);

done();
