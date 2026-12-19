// Node test: SpotifyControls' player store (plugins/spotifyControls/SpotifyStore.ts), which polls
// Spotify's Web API with the Spotify connection's token. A poll answered after stop() or after a
// command (play/pause) is dropped instead of bringing back the old state, and while nothing plays
// the player is asked every 30 s instead of every 2 s.
// Run: node runtime/test/spotifycontrols_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-spotifycontrols-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { SpotifyStore } from ${JSON.stringify(path.join(R, "plugins/spotifyControls/SpotifyStore.ts"))};`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

let now = 1000;
const realNow = Date.now;
Date.now = () => now;   // the store times its idle polls with Date.now
const fetches = [];     // Spotify requests waiting for an answer: { id, method, url }
const stored = new Map();
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => false, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        const body = url === "/users/@me/connections" ? [{ type: "spotify", id: "acc" }] : { access_token: "tok" };
        setImmediate(() => globalThis.__cinderRestDone(id, "200", JSON.stringify(body), ""));
        return true;
    },
    fetch: (id, method, url) => { fetches.push({ id, method, url }); return true; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { SpotifyStore: S } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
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

// Nothing playing: asked every 30 s, not every 2 s (once 10 s have passed since the last command).
for (let i = 0; i < 6; i++) { await after(2000); await answerPoll(player(false)); }
fetches.length = 0;
await after(20_000);
check("paused: no poll for 20 s", polls(), 0);
await after(12_000);
check("then one by 32 s", polls(), 1);
await answerPoll(204);
check("nothing on any device: cleared", [S.track, S.device], [null, null]);
await after(20_000);
check("still idle: no poll", polls(), 0);
S.setPlaying(true);
await answerCommands();
await after(500);
check("a command: asked again at once", polls(), 1);
await answerPoll(player(false));   // Spotify still answers from before the command
check("the first answer after play still says paused: shown", S.isPlaying, false);
await after(2000);
check("but asked again 2 s later (not 30 s)", polls(), 1);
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
process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
