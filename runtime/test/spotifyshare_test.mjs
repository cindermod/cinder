// Node test: SpotifyShareCommands (/track, /album, /artist) and SpotifyStore.fetchTrack(). Spotify and
// your connections are asked only when /album or /artist needs ids that the activity doesn't have:
// never because music plays, and never for /track. The Discord requests and Spotify's answers are fakes.
// Run: node runtime/test/spotifyshare_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let clock = 1_800_000_000_000;
Date.now = () => clock;
let on = false, held = false;   // held: two accounts are connected, or one has just left
const rest = [], logs = [];
const C = bootCinder({
    now: () => clock, pluginEnabled: () => on, changesHeld: () => held,
    log: (_, text) => logs.push(String(text)),
    rest: (id, method, url, body) => { rest.push({ id, method, url, body }); return true; },
});
const [{ default: Plugin }, { SpotifyStore, FluxDispatcher }, S] = await bundle(["plugins/spotifyShareCommands/index.ts", "@webpack/common", "cinder/stores"]);

// fetch: every call waits until the test answers it.
const fetches = [];
globalThis.fetch = (url, opts) => new Promise((resolve, reject) => {
    fetches.push({ url: String(url), auth: opts?.headers?.Authorization, reject,
        answer: (status, body) => resolve({ status, ok: status === 200, json: async () => body }) });
});
const settle = async () => { for (let i = 0; i < 4; i++) { C.tick(); for (let j = 0; j < 3; j++) await new Promise(r => setImmediate(r)); } };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const ready = (id, name) => flux("READY", { user: { id, username: name }, session_id: `s${id}`, users: [], guilds: [], relationships: [],
    private_channels: [{ id: "12", type: 1, recipient_ids: ["2"] }, { id: "13", type: 1, recipient_ids: ["3"] }], read_state: { entries: [], partial: false }, sessions: [] });
const play = (track, extra) => flux("SESSIONS_REPLACE", [{ session_id: "all", status: "online",
    activities: track ? [{ type: 2, name: "Spotify", sync_id: track, details: "Song", state: "Artist", ...extra }] : [] }]);
const answer = (url, body, status = 200) => {
    const r = rest.find(x => !x.done && x.method === "GET" && x.url === url);
    if (!r) throw new Error(`no request for ${url}: ${rest.map(x => x.url).join(", ")}`);
    r.done = true;
    globalThis.__cinderRestDone(r.id, status, JSON.stringify(body), status === 200 ? "" : `HTTP ${status}`);
};
const CONNECTIONS = "/users/@me/connections", TOKEN = "/users/@me/connections/spotify/conn/access-token";
const asked = () => [rest.filter(x => x.url === CONNECTIONS).length, rest.filter(x => x.url === TOKEN).length, fetches.length];
const posts = () => rest.filter(x => x.method === "POST").map(x => [x.url, JSON.parse(x.body).content]);
const signIn = async () => { answer(CONNECTIONS, [{ type: "spotify", id: "conn" }]); await settle(); answer(TOKEN, { access_token: "SECRETtoken" }); await settle(); };
const webTrack = id => ({ id, name: "Song", duration_ms: 1000, album: { id: `${id}-album`, name: "Album", images: [] },
    artists: [{ id: "ar", name: "Artist", uri: "spotify:artist:ar", external_urls: { spotify: "https://open.spotify.com/artist/ar" } }] });
const local = [];
FluxDispatcher.subscribe("MESSAGE_CREATE", a => { if (a.message.flags === 64) local.push([a.message.channel_id, a.message.content]); });
const reset = () => { rest.length = fetches.length = local.length = 0; };

// ---- no plugin
C.sync();
ready("1", "alice");
play("t1");
await settle();
check("music plays, no plugin on: no request at all", [rest.length, fetches.length], [0, 0]);
check("... getTrack() knows the song, without ids, and asks nobody",
    [SpotifyStore.getTrack().id, SpotifyStore.getTrack().album.id ?? null, SpotifyStore.getTrack().artists, rest.length, fetches.length], ["t1", null, [], 0, 0]);
check("... and has no command", C.runCommand("/album", "12"), false);

// ---- the plugin on
on = true;
C.sync();
check("the plugin is on", Plugin.name, "SpotifyShareCommands");
play("t1");
await settle();
check("the plugin on, music plays: still no request", [rest.length, fetches.length], [0, 0]);
C.runCommand("/track", "12");
await settle();
check("/track: its link, and only the message is sent", [posts(), rest.length, fetches.length], [[["/channels/12/messages", "https://open.spotify.com/track/t1"]], 1, 0]);

// /album: one lookup, also for a second command meanwhile, and the answer goes to the command's channel.
reset();
C.setSelected("12", "");
C.runCommand("/album", "12");
C.runCommand("/artist", "13");
C.setSelected("13", "");
await settle();
check("/album and /artist at the same time: one lookup, nothing sent yet", [asked(), posts()], [[1, 0, 0], []]);
await signIn();
check("... Spotify is asked for the track once", fetches.map(f => [f.url, f.auth]), [["https://api.spotify.com/v1/tracks/t1", "Bearer SECRETtoken"]]);
fetches[0].answer(200, webTrack("t1"));
await settle();
check("... each link in the channel its command was used in", posts(),
    [["/channels/12/messages", "https://open.spotify.com/album/t1-album"], ["/channels/13/messages", "https://open.spotify.com/artist/ar"]]);
check("... no token in the track a plugin gets", JSON.stringify(SpotifyStore.getTrack()).includes("SECRET"), false);
reset();
C.runCommand("/album", "12");
await settle();
check("the same song again: known, no lookup", [asked(), posts().length], [[0, 0, 0], 1]);

// The ids are in the activity: nobody is asked.
reset();
play("t2", { metadata: { album_id: "al2", artist_ids: ["ar2"] } });
C.runCommand("/album", "12");
C.runCommand("/artist", "12");
await settle();
check("ids in the activity: links without a lookup", [asked(), posts().map(p => p[1])], [[0, 0, 0], ["https://open.spotify.com/album/al2", "https://open.spotify.com/artist/ar2"]]);

// ---- failure: today's text, a pause of 60 s, then a new try
reset();
play("t3");
C.runCommand("/album hello", "12");
await settle();
fetches[0].reject(new TypeError("fetch https://api.spotify.com: failed"));
await settle();
check("no answer from Spotify: says so, sends nothing", [local, posts()], [[["12", "Failed to find the album on spotify."]], []]);
C.runCommand("/artist", "12");
await settle();
check("... asked again within 60 s: no new lookup", [asked(), local.at(-1)], [[0, 0, 1], ["12", "Failed to find the artist on spotify."]]);
clock += 60_001;
C.runCommand("/album", "12");
await settle();
check("... after 60 s: a new one", fetches.length, 2);
fetches[1].answer(200, webTrack("t3"));
await settle();
check("... which works", posts().map(p => p[1]), ["https://open.spotify.com/album/t3-album"]);

// ---- slow: 5 s, then the same text; the late answer is kept for the next command
reset();
play("t4");
C.runCommand("/album", "12");
await settle();
clock += 4_900;
await settle();
check("4.9 s without an answer: still waiting", local, []);
clock += 200;
await settle();
check("5 s: says that it failed", [local, posts()], [[["12", "Failed to find the album on spotify."]], []]);
C.runCommand("/album", "12");
await settle();
check("... a second try waits for the same lookup", fetches.length, 1);
fetches[0].answer(200, webTrack("t4"));
await settle();
check("... and gets its answer, one message", posts().map(p => p[1]), ["https://open.spotify.com/album/t4-album"]);

// The song changes while the lookup runs: the link is of the song that played at the command.
reset();
play("t5");
C.runCommand("/album", "12");
await settle();
play("t6");
fetches[0].answer(200, webTrack("t5"));
await settle();
check("the next song meanwhile: the link of the one asked for, nobody asked for the other", [posts().map(p => p[1]), fetches.length], [["https://open.spotify.com/album/t5-album"], 1]);

// ---- another account signs in during the lookup: nothing is sent, and nothing said, as that account
reset();
C.runCommand("/album", "12");
await settle();
check("a lookup is on its way", fetches.map(f => f.url), ["https://api.spotify.com/v1/tracks/t6"]);
const gen = S.accountGeneration();
ready("7", "bea");
fetches[0].answer(200, webTrack("t6"));
await settle();
check("another account now: no message, no text, no new request", [S.accountGeneration() - gen, posts(), local, asked()], [1, [], [], [0, 0, 1]]);

// ---- not sure whose answers Discord gives: no token is asked for, and none is kept
reset();
held = true;
ready("1", "alice");
play("t7");
C.runCommand("/album", "12");
await settle();
check("two accounts: nothing asked, says that it failed", [asked(), posts(), local], [[0, 0, 0], [], [["12", "Failed to find the album on spotify."]]]);
held = false;
C.runCommand("/album", "12");
await settle();
check("sure again: asked at once, no pause", asked(), [1, 0, 0]);
held = true;
answer(CONNECTIONS, [{ type: "spotify", id: "conn" }]);
await settle();
check("unsure when the connections come: no token is asked for", asked(), [1, 0, 0]);
held = false;
clock += 60_001;
C.runCommand("/album", "12");
await settle();
answer(CONNECTIONS, [{ type: "spotify", id: "conn" }]);
await settle();
held = true;
answer(TOKEN, { access_token: "SECRETtoken" });
await settle();
check("unsure when the token comes: not used", fetches.length, 0);
held = false;
clock += 60_001;
C.runCommand("/album", "12");
await settle();
check("... nor kept: the next lookup asks again", asked(), [3, 1, 0]);

// ---- another account signs in: its READY isn't there yet, Discord may already answer for it
reset();
play("t8");
C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t" } }));
clock += 60_001;
C.runCommand("/album", "12");
await settle();
check("while somebody signs in: no token is asked for", asked(), [0, 0, 0]);
ready("1", "alice");
play("t8");
C.runCommand("/album", "12");
await settle();
check("signed in: asked", asked(), [1, 0, 0]);

// ---- nothing plays; and no log line has the token
reset();
play(null);
C.runCommand("/album", "12");
await settle();
check("nothing plays: says so, no request", [local, rest.length, fetches.length], [[["12", "You're not listening to any music."]], 0, 0]);
check("fetchTrack() then gives null", await SpotifyStore.fetchTrack(), null);
check("a failed lookup is in the log, a token never", [logs.some(l => l.includes("lookup failed")), logs.some(l => l.includes("SECRET"))], [true, false]);
done();
