// Node test: SpotifyShareCommands asks Spotify only when /album or /artist needs ids that the Spotify
// activity doesn't have; /track and an activity with its ids ask nobody.
// Run: node runtime/test/spotifyshare_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const rest = [], fetched = [];
let held = false;   // two accounts are connected, or one has just left
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, changesHeld: () => held,
    rest: (id, method, url, body) => { rest.push({ id, method, url, body }); return true; },
});
const [{ default: Plugin }] = await bundle(["plugins/spotifyShareCommands/index.ts", "cinder/stores"]);
C.sync();
globalThis.fetch = async url => { fetched.push(String(url)); return { status: 200, ok: true, json: async () => ({
    id: "t1", name: "song", album: { id: "al1", name: "Album", images: [] }, artists: [{ id: "ar1", name: "artist", external_urls: { spotify: "https://open.spotify.com/artist/ar1" } }] }) }; };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const playing = (metadata, song = "t1") => flux("SESSIONS_REPLACE", [{ session_id: "all", status: "online",
    activities: [{ type: 2, name: "Spotify", sync_id: song, details: "song", state: "artist", ...(metadata ? { metadata } : {}) }] }]);
const settle = async () => { for (let i = 0; i < 4; i++) { C.tick(); for (let j = 0; j < 4; j++) await new Promise(r => setImmediate(r)); } };
const answers = [["/users/@me/connections/", { access_token: "tok" }], ["/users/@me/connections", [{ type: "spotify", id: "c1" }]]];
async function answerAll() {
    for (let i = 0; i < 4; i++) {
        for (const r of rest.filter(x => !x.done)) {
            r.done = true;
            globalThis.__cinderRestDone(r.id, 200, JSON.stringify(answers.find(a => r.url.startsWith(a[0]))?.[1] ?? {}), "");
        }
        await settle();
    }
}
const sent = () => rest.filter(r => /\/messages/.test(r.url)).map(r => JSON.parse(r.body).content);
const asked = () => [rest.filter(r => r.url.startsWith("/users/@me/connections")).length, fetched.length];
const run = name => Plugin.commands.find(c => c.name === name).execute([], { channel: { id: "55" } });

flux("READY", { user: { id: "1", username: "ada" }, session_id: "s", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
playing();
await settle();
check("the plugin on, a song playing: nobody is asked", asked(), [0, 0]);
run("track");
await answerAll();
check("/track: its link, nobody asked", [sent().at(-1), asked()], ["https://open.spotify.com/track/t1", [0, 0]]);
playing({ album_id: "alM", artist_ids: ["arM"] });
run("album");
await answerAll();
check("/album with ids in the activity: nobody asked", [sent().at(-1), asked()], ["https://open.spotify.com/album/alM", [0, 0]]);
playing();
run("album");
await answerAll();
check("/album without ids: Spotify is asked for this track", [sent().at(-1), fetched], ["https://open.spotify.com/album/al1", ["https://api.spotify.com/v1/tracks/t1"]]);
run("artist");
await answerAll();
check("/artist for the same song: not asked again", [sent().at(-1), fetched.length], ["https://open.spotify.com/artist/ar1", 1]);
playing(null, "t2");
const before = sent().length;
run("album");
await settle();
run("artist");
await answerAll();
check("two commands while Spotify is being asked: both get their link, one request", [sent().slice(before), fetched.length],
    [["https://open.spotify.com/album/al1", "https://open.spotify.com/artist/ar1"], 2]);
playing(null, "t3");
globalThis.fetch = async url => { fetched.push(String(url)); throw new Error("offline"); };
run("album");
await answerAll();
globalThis.fetch = async url => { fetched.push(String(url)); return { status: 200, ok: true, json: async () => ({ id: "t3", album: { id: "al3" }, artists: [] }) }; };
run("album");
playing({ album_id: "al4", artist_ids: [] }, "t4");
await answerAll();
check("a failed lookup is tried again at once, and the song asked for is the one shared", sent().at(-1), "https://open.spotify.com/album/al3");
const last = sent().length;
playing(null, "t5");
run("album");
flux("READY", { user: { id: "2", username: "bea" }, session_id: "s2", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
await answerAll();
check("another account signs in meanwhile: nothing is sent", sent().length, last);

// ---- not sure whose answers Discord gives: no token is asked for, and none is used
const connections = () => rest.filter(r => r.url === "/users/@me/connections").length;
const tokens = () => rest.filter(r => r.url.startsWith("/users/@me/connections/")).length;
const reply = async (url, body) => {
    const r = rest.find(x => !x.done && x.url.startsWith(url));
    r.done = true;
    globalThis.__cinderRestDone(r.id, 200, JSON.stringify(body), "");
    await settle();
};
globalThis.fetch = async url => { fetched.push(String(url)); return { status: 200, ok: true, json: async () => ({ id: "t5", album: { id: "al5" }, artists: [] }) }; };
rest.length = fetched.length = 0;
held = true;
playing(null, "t5");
run("album");
await settle();
check("two accounts: nothing asked", [asked(), sent()], [[0, 0], []]);
held = false;
run("album");
await settle();
check("sure again: asked at once", [connections(), tokens()], [1, 0]);
held = true;
await reply("/users/@me/connections", [{ type: "spotify", id: "c1" }]);
check("unsure when the connections come: no token is asked for", [connections(), tokens()], [1, 0]);
held = false;
run("album");
await settle();
await reply("/users/@me/connections", [{ type: "spotify", id: "c1" }]);
held = true;
await reply("/users/@me/connections/", { access_token: "tok" });
check("unsure when the token comes: not used", [tokens(), fetched.length], [1, 0]);
held = false;
run("album");
await settle();
check("... nor kept: the next command asks again", connections(), 3);
await answerAll();
check("... and gets its link", sent().at(-1), "https://open.spotify.com/album/al5");

// ---- another account signs in: its READY isn't there yet, Discord may already answer for it
flux("READY", { user: { id: "1", username: "ada" }, session_id: "s", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
playing(null, "t6");
rest.length = fetched.length = 0;
C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t" } }));
run("album");
await settle();
check("while somebody signs in: no token is asked for", asked(), [0, 0]);
flux("READY", { user: { id: "1", username: "ada" }, session_id: "s3", users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] });
playing(null, "t6");
run("album");
await settle();
check("signed in: asked", connections(), 1);

// ---- Discord refuses the message
playing({ album_id: "al9", artist_ids: ["ar9"] }, "t9");
const failed = run("track").then(() => "sent", e => e.message);
await settle();
const post = rest.find(r => !r.done && /\/messages/.test(r.url));
post.done = true;
globalThis.__cinderRestDone(post.id, 0, "", "request failed");
check("a message that can't be sent: the command fails, so it is reported", await failed, "POST /channels/:id/messages: request failed");
done();
