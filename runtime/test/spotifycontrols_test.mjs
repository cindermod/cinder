// Node test: SpotifyControls' player store (plugins/spotifyControls/SpotifyStore.ts), which polls
// Spotify's Web API with the Spotify connection's token. A poll answered after stop() or after a
// command (play/pause) is dropped instead of bringing back the old state, and while nothing plays
// the player is asked every 10 s instead of every 2 s.
// Run: node runtime/test/spotifycontrols_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000;
const realNow = Date.now;
Date.now = () => now;   // the store times its idle polls with Date.now
const fetches = [];     // Spotify requests waiting for an answer: { id, method, url }
const stored = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: () => false,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        const body = url === "/users/@me/connections" ? [{ type: "spotify", id: "acc" }] : { access_token: "tok" };
        setImmediate(() => globalThis.__cinderRestDone(id, "200", JSON.stringify(body), ""));
        return true;
    },
    fetch: (id, method, url) => { fetches.push({ id, method, url }); return true; },
});
const { SpotifyStore: S } = await bundle("plugins/spotifyControls/SpotifyStore.ts");

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const after = async ms => { for (let t = 0; t < ms; t += 500) { now += Math.min(500, ms - t); C.tick(); await flush(); } };
const player = playing => ({ is_playing: playing, progress_ms: 1000, device: { id: "d1", is_active: true, volume_percent: 50 }, shuffle_state: false, repeat_state: "off",
    item: { type: "track", id: "t1", name: "Song", duration_ms: 200000, album: { id: "a", name: "Album", images: [] }, artists: [] } });
// Answers the oldest waiting GET of the player (204: nothing playing).
const answerPoll = async state => {
    await flush();
    const i = fetches.findIndex(f => f.method === "GET");
    if (i < 0) return false;
    const [f] = fetches.splice(i, 1);
    if (state === 204) globalThis.__cinderFetchDone(f.id, "204", "", "HTTP/1.1 204 No Content\r\n", "");
    else globalThis.__cinderFetchDone(f.id, "200", "", "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n", JSON.stringify(state));
    await flush();
    return true;
};
const answerCommands = async () => {
    await flush();
    for (const f of fetches.filter(f => f.method !== "GET")) globalThis.__cinderFetchDone(f.id, "204", "", "HTTP/1.1 204 No Content\r\n", "");
    fetches.splice(0, fetches.length, ...fetches.filter(f => f.method === "GET"));
    await flush();
};
const polls = () => fetches.filter(f => f.method === "GET").length;

S.start();
await answerPoll(player(true));
check("playing: shown", [S.isPlaying, S.track?.name], [true, "Song"]);

// A poll on its way when you press pause: its answer (still playing) does not undo the pause.
await after(2000);
check("the next poll goes out after 2 s", polls(), 1);
S.setPlaying(false);
await answerPoll(player(true));
check("pause pressed meanwhile: the older answer is dropped", S.isPlaying, false);
await answerCommands();
await after(500);
await answerPoll(player(false));
check("and the poll after the command shows the new state", S.isPlaying, false);

// Nothing playing: asked every 10 s, not every 2 s (once 10 s have passed since the last command).
for (let i = 0; i < 6; i++) { await after(2000); await answerPoll(player(false)); }
fetches.length = 0;
await after(8_000);
check("paused: no poll for 8 s", polls(), 0);
await after(4_000);
check("then one by 12 s", polls(), 1);
await answerPoll(204);
check("nothing on any device: cleared", [S.track, S.device], [null, null]);
await after(8_000);
check("still idle: no poll", polls(), 0);
S.setPlaying(true);
await answerCommands();
await after(500);
check("a command: asked again at once", polls(), 1);
await answerPoll(player(false));   // Spotify still answers from before the command
check("the first answer after play still says paused: shown", S.isPlaying, false);
await after(2000);
check("but asked again 2 s later (not 10 s)", polls(), 1);
await answerPoll(player(true));
check("then playing", S.isPlaying, true);
await after(2000);
check("playing again: every 2 s", polls(), 1);

// stop() while a poll is on its way: its answer does not bring the player back.
S.stop();
await answerPoll(player(true));
check("stopped: a late answer is dropped", [S.track, S.isPlaying], [null, false]);
S.setPlaying(true);   // the hover controls are gone, but a click may still be on its way
await answerCommands();
await after(1000);
check("stopped: no poll after a command", polls(), 0);

Date.now = realNow;
done();
