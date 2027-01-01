// Feed the real store synthetic activity and hold the metadata response until
// the command is no longer current. Both transports are in-memory fakes.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let held = false, enabled = true;
const requests = [], work = [], notices = [];
const C = bootCinder({
    pluginEnabled: () => enabled, now: () => 1000, changesHeld: () => held,
    settingGet: (_, key) => key === "welcomeSeen" ? "true" : undefined,
    rest: (id, method, url, body) => { requests.push({ id, method, url, body }); return true; },
});
const [{ default: plugin }, { FluxDispatcher }] = await bundle([
    "plugins/spotifyShareCommands/index.ts", "@webpack/common",
], { imports: BOOT_IMPORTS });
C.sync();
ok("SpotifyShareCommands started", plugin.started);
const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [] } }));
ready("10");
FluxDispatcher.subscribe("MESSAGE_CREATE", ({ message }) => {
    if (message?.flags === 64) notices.push(message.content);
});
const song = { id: "track1", album: { id: "album1" }, artists: [{ external_urls: { spotify: "https://open.spotify.com/artist/artist1" } }] };
globalThis.fetch = () => new Promise(resolve => work.push(resolve));
const play = sync_id => C.flux("SESSIONS_REPLACE", JSON.stringify({ op: 0, t: "SESSIONS_REPLACE", d: [
    { session_id: "all", status: "online", activities: [{ type: 2, name: "Spotify", sync_id, details: "example", state: "artist" }] },
] }));
let seq = 0;
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const answer = async (command, before = () => {}, track = song) => {
    play("fixture" + ++seq);
    C.runCommand("/" + command, "77");
    for (let n = 0; n < 4; n++) {
        await settle();
        for (const r of requests.splice(0)) {
            if (r.method !== "GET") throw new Error("send before the lookup");
            const data = r.url === "/users/@me/connections" ? [{ type: "spotify", id: "fixture" }] : { access_token: "mock" };
            C.restDone(r.id, 200, JSON.stringify(data), "");
        }
    }
    check(command + " started the lookup", work.length, 1);
    before();
    work.shift()({ ok: !!track, status: track ? 200 : 404, json: async () => track });
    await settle();
    const sent = requests.splice(0);
    for (const r of sent) C.restDone(r.id, 200, "{}", "");
    await settle();
    return sent.map(r => [r.method, r.url, JSON.parse(r.body).content]);
};

const restart = () => { enabled = false; C.sync(); enabled = true; C.sync(); };
const overlap = () => {
    held = true;
    C.accountsChanged();
    held = false;
    C.accountsChanged();
};
check("account change", await answer("album", () => ready("20")), []);
check("same-account reconnect", await answer("artist", () => ready("20")), []);
check("plugin restart", await answer("album", restart), []);
check("temporary account overlap", await answer("artist", overlap), []);
check("a stale failure sends nothing", await answer("artist", restart, null), []);
check("no error crosses a restart", notices, []);
check("current album and optional text", await answer("album river"), [["POST", "/channels/77/messages", "river https://open.spotify.com/album/album1"]]);
check("current artist", await answer("artist"), [["POST", "/channels/77/messages", "https://open.spotify.com/artist/artist1"]]);
check("no extra requests", [requests, work], [[], []]);
done();
