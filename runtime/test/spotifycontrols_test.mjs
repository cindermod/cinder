// Node test: SpotifyControls' player store (plugins/spotifyControls/SpotifyStore.ts), which polls
// Spotify's Web API with the Spotify connection's token. A poll answered after stop() or after a
// command (play/pause) is dropped instead of bringing back the old state, and while nothing plays
// the player is asked every 10 s instead of every 2 s. After an account switch the store starts over.
// Run: node runtime/test/spotifycontrols_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000;
const realNow = Date.now;
Date.now = () => now;   // the store times its idle polls with Date.now
const fetches = [];     // Spotify requests waiting for an answer: { id, method, url }
const stored = new Map();
let account = "A", held = false;           // whose connections Discord answers with; two accounts connected, or one just left
const spotifyOf = { A: "accA", B: "accB" };
let holdRest = false;
const asked = [], waitingRest = [];       // Discord requests: all, and those not answered yet
let panel;
const C = bootCinder({
    uiSet: (slot, json) => { if (slot === "accountpanel-above") panel = json ? JSON.parse(json) : null; },
    changesHeld: () => held,
    now: () => now, pluginEnabled: () => false,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        const mine = spotifyOf[account];
        const body = url === "/users/@me/connections" ? mine ? [{ type: "spotify", id: mine }] : [] : { access_token: `tok-${url.split("/").at(-2)}` };
        const answer = () => globalThis.__cinderRestDone(id, "200", JSON.stringify(body), "");
        asked.push(url);
        if (holdRest) waitingRest.push(answer);
        else setImmediate(answer);
        return true;
    },
    fetch: (id, method, url, headers) => { fetches.push({ id, method, url, token: /tok-\w+/.exec(JSON.stringify(headers))?.[0] }); return true; },
});
const [{ SpotifyStore: S }, { default: Plugin, settings }, { renderAll }] = await bundle(["plugins/spotifyControls/SpotifyStore.ts", "plugins/spotifyControls/index.tsx", "cinder/ui"]);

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

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "A" }, session_id: "s", guilds: [] } }));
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

// ---- an account switch
const shown = () => [S.track?.name ?? null, S.device?.id ?? null, S.isPlaying];
const NOTHING = [null, null, false];
const answer = async (f, status, state) => {
    fetches.splice(fetches.indexOf(f), 1);
    globalThis.__cinderFetchDone(f.id, String(status), "", `HTTP/1.1 ${status} X\r\n`, state ? JSON.stringify(state) : "");
    await flush();
};
const song = name => { const p = player(true); p.item.name = name; return p; };
// The stores hear of a login; the plugin only once its READY handler runs, a moment later.
const login = who => {
    account = who;
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: who === "A" ? "1" : who === "B" ? "2" : "3", username: who }, session_id: `s-${who}`,
        users: [], guilds: [], relationships: [], private_channels: [], read_state: { entries: [], partial: false }, sessions: [] } }));
};
const ready = async who => {
    login(who);
    Plugin.flux.READY();
    await flush();
};
// A's player is shown, with nothing on its way.
const showA = async () => {
    held = holdRest = false;
    fetches.length = asked.length = waitingRest.length = 0;
    S.stop();
    await ready("A");
    S.start();
    await flush();
    await answer(fetches[0], 200, song("Song A"));
};

// Render the real account panel. Hide a pause for this player, not the next one.
const poll = S.poll;
S.poll = async () => {};
const paused = () => {
    S.track = {
        id: "t", name: "t".repeat(28) + "🙂xx", duration: 200000,
        artists: [{ name: "a".repeat(32) + "e\u0301xx", id: "ar" }],
        album: { id: "al", name: "b".repeat(32) + "👩‍💻xx" },
    };
    S.device = { id: "d", is_active: true };
    S.isPlaying = false;
};
const labels = node => node ? [node.s, ...(node.c ?? []).flatMap(labels)].filter(Boolean) : [];
const draw = (elapsed = 0) => { now += elapsed; renderAll(); return !!panel; };
Plugin.start();
paused();
draw();
check("panel labels keep emoji and accents intact", labels(panel).slice(0, 5),
    ["t".repeat(28) + "…", "by ", "a".repeat(32) + "…", "on ", "b".repeat(32) + "…"]);
// The slot is a card of its own in the account panel's column: a height or a way up of its own would put the player somewhere else.
const place = Object.entries(panel.st ?? {}).filter(([k]) => /^(h|minH|maxH|m[a-z]?|top|bottom|left|right|abs|pos)$/.test(k));
check("the player stays where the account panel's column puts it, 8 px above the next card", Object.fromEntries(place), { m: [0, 0, 8, 0] });
const actions = node => node ? [...(node.ptr ? [node] : []), ...(node.c ?? []).flatMap(actions)] : [];
const metadata = actions(panel).slice(0, 3);
check("metadata links keep the full names", metadata.map(n => [n.link, n.al]),
    [S.track.name, S.track.artists[0].name, S.track.album.name].map(name => [1, name]));
const seekNames = actions(panel).slice(3, -5).map(n => n.al);
check("every fifth seek position has its time", [seekNames.length, seekNames.filter(Boolean)],
    [30, ["Go to 0:30", "Go to 1:03", "Go to 1:36", "Go to 2:10", "Go to 2:43", "Go to 3:16"]]);
S.track.album.image = { url: "https://example.test/cover", width: 48, height: 48 };
draw();
check("album cover has a name", actions(panel)[0].al, "Album Image");
delete S.track.album.image;
S.track.name = "t".repeat(28) + "🙂";
S.track.artists = [{ name: "a".repeat(29) + "👩‍💻zz", id: "1" }, { name: "Z", id: "2" }];
draw();
check("an exact fit stays whole and an ellipsis ends the artists", labels(panel).slice(0, 4),
    [S.track.name, "by ", "a".repeat(29) + "…", "on "]);
check("hide a paused player at five minutes", [draw(299999), draw(1), draw(1)], [true, false, false]);
Plugin.stop();
Plugin.start();
paused();
check("a new player gets its own five minutes", [draw(), draw(300001)], [true, false]);
await ready("B");
paused();
check("another login gets its own five minutes", [draw(), draw(300001)], [true, false]);
S.isPlaying = true;
check("playing brings the player back", draw(), true);
S.isPlaying = false;
check("another pause starts over", [draw(), draw(299999), draw(1)], [true, true, false]);
// Hover the card, then let it disappear before the mouse can leave.
settings.store.hoverControls = true;
S.isPlaying = true;
const buttons = () => { draw(); return labels(panel).includes("shuffle"); };
const hover = event => { C.uiClick(panel.click, event); return buttons(); };
check("hover only: enter and leave", [buttons(), hover(3), hover(4), hover(3)], [false, true, false, true]);
S.device.is_active = false;
check("inactive device hides the card", draw(), false);
S.device.is_active = true;
check("device returns without a hover", [buttons(), hover(3)], [false, true]);
S.isPlaying = false;
check("timeout hides the hovered card", [draw(), draw(300000)], [true, false]);
S.isPlaying = true;
check("playback resumes without a hover", [buttons(), hover(3), hover(4)], [false, true, false]);
settings.store.hoverControls = false;
check("hover disabled always shows controls", buttons(), true);
Plugin.stop();
S.poll = poll;

// Re-enable on the same account while the old request is still in flight.
await showA();
const oldPoll = S.poll(true);
await flush();
const previous = fetches[0];
S.setVolumeSoon(80);
S.stop();
S.setVolumeSoon(75);   // a late callback from the previous control
S.start();
await flush();
check("restart starts a fresh poll immediately", polls(), 2);
await answer(previous, 200, song("Old"));
await oldPoll;
check("the earlier answer cannot bring back the old track", shown(), NOTHING);
await after(2000);
check("the old completion cannot unlock the new poll or send a delayed command", fetches.map(f => f.method), ["GET"]);
await answer(fetches[0], 200, song("Current"));
check("the fresh poll still updates the player", shown(), ["Current", "d1", true]);

await showA();
check("account A: its player, with its token", [shown(), fetches.length], [["Song A", "d1", true], 0]);
asked.length = 0;
await ready("A");
check("the same account connects again: still shown, nothing asked", [shown(), asked, fetches.length], [["Song A", "d1", true], [], 0]);

await ready("B");
check("another account: A's player is gone at once", [shown(), S.volume, S.position], [NOTHING, 0, 0]);
check("B's own Spotify is asked for, with B's token", [asked, fetches.map(f => f.token)],
    [["/users/@me/connections", "/users/@me/connections/spotify/accB/access-token"], ["tok-accB"]]);
await answer(fetches[0], 200, song("Song B"));
check("and shown", shown(), ["Song B", "d1", true]);

// A poll of A's on its way: its answer isn't shown for B, and doesn't keep B's poll from going out.
await showA();
await after(2000);
const late = fetches[0];
await ready("B");
check("B is asked for while A's poll waits", fetches.map(f => f.token), ["tok-accA", "tok-accB"]);
await answer(late, 200, song("Song A"));
check("A's late answer is dropped", shown(), NOTHING);
await after(2000);
check("and B's poll still counts as on its way: no second one", fetches.map(f => f.token), ["tok-accB"]);
await answer(fetches[0], 200, song("Song B"));
check("B's answer is shown", shown(), ["Song B", "d1", true]);

// A command of A's on its way.
await showA();
const volume = S.setVolume(80), seek = S.seek(5000), next = S.next();
await flush();
const commands = fetches.filter(f => f.method !== "GET");
check("three commands with A's token", commands.map(f => f.token), ["tok-accA", "tok-accA", "tok-accA"]);
await ready("B");
await answer(commands[0], 204);
await answer(commands[1], 204);
await answer(commands[2], 401);
await Promise.all([volume, seek, next]);
check("their answers change nothing for B", [S.volume, S.position, shown()], [0, 0, NOTHING]);
check("a refused one isn't sent again with B's token", fetches.filter(f => f.method !== "GET").length, 0);

// Refused, and the switch comes while a new token is asked for.
await showA();
holdRest = true;
const refused = S.next();
await flush();
await answer(fetches[0], 401);
check("a refused command: a new token is asked for", waitingRest.length, 1);
holdRest = false;
await ready("B");
waitingRest.shift()();
await refused;
await flush();
check("the command isn't sent again with B's token", fetches.map(f => [f.method, f.token]), [["GET", "tok-accB"]]);

// A volume picked right before the switch.
await showA();
S.setVolumeSoon(80);
await ready("B");
await after(1000);
check("a volume picked right before the switch isn't sent to B's", fetches.map(f => [f.method, f.token]), [["GET", "tok-accB"]]);
await showA();
S.setVolumeSoon(70);
S.setVolumeSoon(80);
await after(1000);
check("without a switch: sent once", fetches.filter(f => f.method === "PUT").map(f => /volume_percent=(\d+)/.exec(f.url)[1]), ["80"]);

// A cached connection and a queued volume change must also wait for a confirmed login.
await showA();
S.setVolumeSoon(80);
C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
S.next();
await after(2500);
check("no delayed volume, command or poll during sign-in", fetches.length, 0);

// B signs in, its READY isn't there yet: Discord already answers for B.
await showA();
S.stop();
await ready("C");
await ready("A");
C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t" } }));
account = "B";
asked.length = 0;
S.start();
await after(4000);
check("while B signs in: no token is asked for", [asked, fetches.length], [[], 0]);
await ready("B");
check("then B's", fetches.map(f => f.token), ["tok-accB"]);

// The token request of A's on its way.
await showA();
S.stop();
await ready("B");
await ready("A");
holdRest = true;
S.start();
await flush();
check("A's connections are asked for", waitingRest.length, 1);
holdRest = false;
const lateRest = waitingRest.shift();
await ready("B");
lateRest();
await flush();
check("the late answer gives no token: only B's is used", [asked.filter(u => u.includes("accA")).length, fetches.map(f => f.token)], [1, ["tok-accB"]]);

// Switched while the plugin was off.
await showA();
S.stop();
login("B");
S.start();
await flush();
check("turned on after the switch: B's token", fetches.map(f => f.token), ["tok-accB"]);

// Pressed before the store heard of the switch: not for B's player.
await showA();
login("B");
await S.setPlaying(false);
await flush();
check("a command for A's player isn't sent to B's", fetches.map(f => [f.method, f.token]), [["GET", "tok-accB"]]);

// Two accounts are connected, or A has just left: Discord may still answer for A.
await showA();
asked.length = 0;
held = true;
await ready("B");
await after(6000);
check("not sure yet whose answers come: nothing shown, nothing asked", [shown(), asked, fetches.length], [NOTHING, [], 0]);
held = false;
await after(2000);
check("sure again: B's token", fetches.map(f => f.token), ["tok-accB"]);

// An account without Spotify, and back.
await showA();
await ready("C");
await after(10_000);
check("no Spotify: nothing shown, Discord asked once", [shown(), asked.filter(u => u.endsWith("/connections")).length, fetches.length], [NOTHING, 2, 0]);
await ready("B");
check("the next account doesn't wait for that", fetches.map(f => f.token), ["tok-accB"]);
S.stop();


// ---- pausing keeps the time played since the last poll
S.stop(); fetches.length = 0;
S.start();
await answerPoll(player(true));
now += 2500;
const heard = S.position;
S.setPlaying(false);
check("paused 2.5 s after a poll: at 3.5 s, so Previous restarts the track", [heard, S.position], [3500, 3500]);
S.setPlaying(true);
check("and goes on from there", S.position, 3500);
S.stop();

Date.now = realNow;
done();
