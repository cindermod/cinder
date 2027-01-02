// Node test: MusicRichPresence. The song from Last.fm or ListenBrainz becomes Vencord's activity, and is
// added to the presence Phoenix sends, but never while the user hides what they do: invisible, Activity
// Sharing off or not known yet, IgnoreActivities, GameActivityToggle.
// Run: node runtime/test/musicrichpresence_test.mjs (needs npm install in runtime/tools).
import { sharingTable } from "./activity_sharing_table.mjs";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const APP = "1108588077900898414"; // private-check: ok, Vencord's public application
const stored = new Map(), on = new Set(["MusicRichPresence"]);
const rest = [];
let heldCovers = null;
let held = null;      // while a list, the settings answers wait in it
let remote = null, linksFail = false;   // the settings GET answers with; whether Discord takes a link
let later = 0, twoConnected = false, sole = [1, 0], arrived, meId = null;   // (null: who signed in)
const C = bootCinder({
    now: () => Date.now() + later, changesHeld: () => twoConnected, soleAccount: () => twoConnected ? null : sole, eventAccounts: () => arrived === undefined ? (twoConnected ? null : sole) : arrived, pluginEnabled: name => on.has(name),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url, body) => {
        rest.push(`${method} ${url}`);
        let status = 200, out = {};
        if (url.endsWith("/assets")) out = [{ name: "lastfm-large", id: "11" }, { name: "lastfm-small", id: "12" }, { name: "listenbrainz-large", id: "21" }, { name: "listenbrainz-small", id: "22" }, { name: "placeholder", id: "31" }];
        else if (url.endsWith("/external-assets")) {
            if (linksFail) { status = 400; out = { code: 1, message: "no" }; }
            else out = JSON.parse(body).urls.map(u => ({ url: u, external_asset_path: `external/${u.length}` }));
        }
        const reply = () => {
            if (url === "/users/@me") out = { id: meId ?? C.currentLogin()?.id };
            if (url === "/users/@me/settings-proto/1") out = remote === null ? {} : { settings: remote };
            globalThis.__cinderRestDone(id, String(status), JSON.stringify(out), status === 200 ? "" : `HTTP ${status}`);
        };
        if (heldCovers && url.endsWith("/external-assets")) heldCovers.push(reply);
        else if (held && /^\/users\/@me(\/settings-proto\/1)?$/.test(url)) held.push(reply); else setImmediate(reply);
        return true;
    },
});
// fetch: requests recorded, answered by answer(url): { status, json }, or an Error for no network.
const asked = [];
let answer = () => ({ status: 200, json: {} });
globalThis.fetch = async (url, init) => {
    asked.push([String(url), init?.headers]);
    const a = answer(String(url));
    if (a instanceof Error) throw a;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.json };
};

const [{ default: Plugin, updatePresence }, , , { UserStore }] = await bundle(["plugins/musicRichPresence/index.tsx", "plugins/ignoreActivities/index.ts", "plugins/gameActivityToggle/index.ts", "@webpack/common"]);
const s = Plugin.settings.store;
C.sync();

const b64 = bytes => Buffer.from(bytes).toString("base64");
const SHARING_ON = b64([0x5a, 4, 0x1a, 2, 0x08, 1]), SHARING_OFF = b64([0x5a, 2, 0x1a, 0]);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
const ready = (proto, user = "1") => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: user }, guilds: [], ...(proto === undefined ? {} : { user_settings_proto: proto }) } }));
const sharingUpdate = (proto, partial = false) => C.flux("USER_SETTINGS_PROTO_UPDATE", JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE", d: { settings: { type: 1, proto }, partial } }));
// The activities that go out when Phoenix sends a presence with these.
const send = (activities = [], status = "online", op = 3) => {
    const presence = { status, since: 0, activities, afk: false };
    const text = C.intercept(`send:${op}`, JSON.stringify({ op, d: op === 2 ? { token: "t", presence } : presence }));
    if (text.startsWith("HOLD")) return [];   // the core then leaves the activities out (core/presence_guard.h)
    const d = text ? JSON.parse(text).d : op === 2 ? { presence } : presence;
    return (op === 2 ? d.presence : d).activities;
};
const names = list => list.map(a => a.name);
const track = (extra = {}) => ({
    name: "Song", artist: { "#text": "Band & Co" }, album: { "#text": "Album" }, url: "https://www.last.fm/song",
    image: [{ size: "small", "#text": "https://img.example/s.png" }, { size: "large", "#text": "https://img.example/l.png" }],
    "@attr": { nowplaying: "true" }, ...extra,
});
const plays = (...tracks) => () => ({ status: 200, json: { recenttracks: { track: tracks } } });

// ---- Nothing without what it needs ----
ready(SHARING_ON);
await updatePresence();
check("no username: nobody is asked", asked.length, 0);
s.username = "alice";
await updatePresence();
check("Last.fm without a key: nobody is asked", asked.length, 0);

// ---- Last.fm ----
s.apiKey = "key1";
// An artwork reply is not permission to ask for a logo after sharing was turned off.
const art = (name, id) => plays(track({ name, image: [{ size: "large", "#text": `https://img.example/${id}.png` }] }));
heldCovers = [];
answer = art("First", "first");
const first = updatePresence();
await flush();
check("new text while the first cover loads", [heldCovers.length, send()[0]?.details, send()[0]?.assets.large_image], [1, "First", undefined]);
const beforeOff = rest.length;
sharingUpdate(SHARING_OFF, true);
heldCovers.shift()();
await first;
check("no logo lookup after sharing stops", [rest.length - beforeOff, send()], [0, []]);
heldCovers = null;
answer = plays();
ready(SHARING_ON);
await flush();
answer = plays(track(), track({ "@attr": undefined }));
await updatePresence();
const u = new URL(asked.at(-1)[0]);
check("Last.fm: the request", [u.host, Object.fromEntries(u.searchParams)], ["ws.audioscrobbler.com", { method: "user.getrecenttracks", api_key: "key1", user: "alice", limit: "1", format: "json" }]);
const [a] = send();
check("the activity, as Vencord builds it", a, {
    application_id: APP, name: "some music", details: "Song", state: "Band & Co", status_display_type: 1,
    assets: { large_text: "Album", large_image: "mp:external/25", small_image: "12", small_text: "lastfm", large_url: "https://www.last.fm/music/Band%20%26%20Co/Album" },
    type: 0, flags: 1, details_url: "https://www.last.fm/song", state_url: "https://www.last.fm/music/Band%20%26%20Co",
});
check("after Discord's own", names(send([{ name: "Game", type: 0 }])), ["Game", "some music"]);

let before = rest.length;
await updatePresence();
check("the same song again: Discord isn't asked again", rest.length, before);
answer = plays(track({ name: "Song 2" }));
await updatePresence();
check("a new song, same cover: the link isn't sent again", [send()[0].details, rest.length], ["Song 2", before]);

// Two tracks skip ahead while the artwork is still loading. Only the newest cover can win.
heldCovers = [];
answer = art("Second", "second");
const pending = updatePresence();
await flush();
const status = { name: "Custom Status", type: 4, state: "Here" };
check("old track retired before the next cover", send([status]).map(a => a.details ?? a.name), ["Custom Status", "Second"]);
answer = art("Third", "third-longer");
const newest = updatePresence();
await flush();
check("skip while waiting for art", [heldCovers.length, send()[0]?.details], [2, "Third"]);
heldCovers[1]();
await newest;
const latest = send()[0];
check("the latest picture appears", [latest.details, latest.assets.large_image], ["Third", "mp:external/" + "https://img.example/third-longer.png".length]);
heldCovers[0]();
await pending;
check("out of order covers leave the latest activity alone", send()[0], latest);
answer = art("Fourth", "second");
const warm = rest.length;
await updatePresence();
check("a known cover needs no request", [rest.length, send()[0]?.details], [warm, "Fourth"]);
heldCovers = null;
answer = plays(track({ name: "Song 2" }));
await updatePresence();

// ---- What the user hides ----
check("invisible: nothing", send([], "invisible"), []);
sharingUpdate(SHARING_OFF);
check("Activity Sharing off: nothing", send(), []);
remote = SHARING_ON;
ready(undefined);
check("a new login that doesn't say: nothing until Discord has answered", send(), []);
await flush();
check("then it is added", names(send()), ["some music"]);

on.add("IgnoreActivities"); C.sync();
const ignore = C.plugins.find(p => p.name === "IgnoreActivities"), game = C.plugins.find(p => p.name === "GameActivityToggle");
check("IgnoreActivities that hides nothing: added", names(send()), ["some music"]);
ignore.settings.store.ignorePlaying = true;
check("IgnoreActivities hides playing: nothing", send(), []);
s.useListeningStatus = true;
await updatePresence();
check("... listening isn't hidden", [send()[0]?.type], [2]);
ignore.settings.store.idsList = APP; ignore.settings.store.listMode = 1;
check("... its application id is on the list: nothing", send(), []);
ignore.settings.store.idsList = "";
const filter = ignore.gatewaySend.PRESENCE_UPDATE;
ignore.gatewaySend.PRESENCE_UPDATE = d => { if (d.activities.length === 1 && d.activities[0].application_id) throw new Error("x"); };
check("a filter that fails: nothing", send(), []);
ignore.gatewaySend.PRESENCE_UPDATE = filter;
ignore.started = false;
check("a filter that isn't running yet: nothing", send(), []);
ignore.started = true;
on.delete("IgnoreActivities"); on.add("GameActivityToggle"); C.sync();
check("GameActivityToggle that hides nothing: added", send().length, 1);
game.settings.store.showSpotify = false;
check("GameActivityToggle hides listening: nothing", send(), []);
on.delete("GameActivityToggle"); C.sync();

// ---- Other activities ----
const spotify = { name: "Spotify", type: 2 }, custom = { name: "Custom Status", type: 4, state: "hi" };
check("Spotify plays: only Spotify", names(send([spotify])), ["Spotify"]);
s.hideWithSpotify = false;
await updatePresence();
check("... unless that is off", send([spotify]).length, 2);
s.hideWithActivity = true;
await updatePresence();
check("hidden with any other activity", names(send([{ name: "Game", type: 0 }])), ["Game"]);
check("a custom status isn't one", send([custom]).length, 2);
s.hideWithActivity = "false";   // saved as something that is neither on nor off: hidden, rather than shown to others
await updatePresence();
check("... and when that can't be read", names(send([{ name: "Game", type: 0 }])), ["Game"]);
s.hideWithActivity = false;

// ---- Settings of the activity ----
const made = async change => { Object.assign(s, change); await updatePresence(); return send()[0]; };
check("artist - song", (await made({ nameFormat: "artist-first" })).name, "Band & Co - Song 2");
check("custom text", (await made({ nameFormat: "status-name", statusName: "{title} of {album}" })).name, "Song 2 of Album");
// Only the template supplies placeholders. A value never supplies another one.
answer = plays(track({ name: "$&", artist: { "#text": "{album} $$" }, album: { "#text": "{title}" } }));
const literal = "{artist} • {album} — {title} | {artist} {unknown}";
check("literal values in the status name", (await made({ nameFormat: "status-name", statusName: literal })).name,
    "{album} $$ • {title} — $& | {album} $$ {unknown}");
answer = plays(track({ name: "One", artist: { "#text": "{title}" }, album: undefined }));
check("literal values when the album is missing", (await made({ nameFormat: "album", statusName: "{artist}/{album}/{title}" })).name, "{title}//One");
check("literal values when the service name is missing", (await made({ nameFormat: "service-name" })).name, "{title}//One");
answer = plays(track({ name: "Song 2" }));
check("an empty name isn't sent", (await made({ nameFormat: "status-name", statusName: " " })).name, "some music");
const shared = await made({ shareUsername: true, clickableLinks: false, statusDisplayType: "track" });
check("profile button, no links, song in the member list", [shared.buttons, shared.metadata, shared.details_url, shared.status_display_type], [["Last.FM Profile"], { button_urls: ["https://www.last.fm/user/alice"] }, undefined, 2]);
check("no cover: the logo", (await made({ showAlbumCover: false })).assets, { large_text: "Album", large_image: "11" });
check("... or the placeholder", (await made({ missingArt: "placeholder", showLogo: false })).assets, { large_text: "Album", large_image: "31" });
linksFail = true;
answer = plays(track({ image: [{ size: "large", "#text": "https://img.example/other.png" }] }));
check("a cover Discord doesn't take: the song with the logo", (await made({ showAlbumCover: true })).assets, { large_text: "Album", large_image: "11" });
linksFail = false;

// ---- Silence and failures ----
answer = plays(track({ "@attr": undefined }));
await updatePresence();
check("nothing plays: nothing is added", send(), []);
answer = plays(track());
await updatePresence();
answer = () => new Error("offline");
await updatePresence();
check("Last.fm doesn't answer: nothing is added", send(), []);
answer = () => ({ status: 403, json: { error: 10 } });
await updatePresence();
before = asked.length;
await updatePresence();
check("a refused key isn't sent again", asked.length, before);
s.apiKey = "key2";
answer = plays(track());
await updatePresence();
check("a new key is", [asked.length, send().length], [before + 1, 1]);
answer = () => ({ status: 429, json: {} });
await updatePresence();
answer = plays(track());
await updatePresence();
check("too many requests doesn't make the key unusable", send().length, 1);

// A slow answer of an earlier check doesn't replace a newer one.
let release;
const slow = new Promise(r => release = r), quick = globalThis.fetch;
globalThis.fetch = async () => { await slow; return { ok: true, status: 200, json: async () => plays(track({ name: "Old" }))().json }; };
const old = updatePresence();
globalThis.fetch = quick;
answer = plays(track({ name: "New" }));
await updatePresence();
release();
await old;
check("an answer that comes too late changes nothing", send()[0].details, "New");

// ---- ListenBrainz ----
Object.assign(s, { scrobblerBackend: "listenbrainz", clickableLinks: true, showLogo: true, nameFormat: "service-name" });
const listen = meta => ({ status: 200, json: { payload: { listens: [{ playing_now: true, track_metadata: { track_name: 'So "x"', artist_name: "Band", release_name: "Rel", ...meta } }] } } });
answer = url => url.includes("playing-now") ? listen({ additional_info: { recording_mbid: "r1", release_mbid: "m1", artist_mbids: ["a1"], music_service_name: "Player" } })
    : url === "https://coverartarchive.org/release/m1" ? { status: 200, json: { images: [{ thumbnails: { large: "https://art.example/1.jpg" } }] } } : { status: 404, json: {} };
asked.length = 0;
await updatePresence();
let b = send()[0];
check("ListenBrainz: name, links and cover", [b.name, b.details_url, b.state_url, b.assets.large_url, b.assets.large_image, b.assets.small_image],
    ["Player", "https://listenbrainz.org/track/r1", "https://listenbrainz.org/artist/a1", "https://listenbrainz.org/release/m1", "mp:external/25", "22"]);
check("ListenBrainz: the request", asked[0][0], "https://api.listenbrainz.org/1/user/alice/playing-now");
await updatePresence();
check("the cover is looked up once", asked.filter(x => x[0].includes("coverart")).length, 1);

asked.length = 0;
answer = url => url.includes("playing-now") ? listen({}) : url.includes("musicbrainz.org") ? { status: 200, json: { recordings: [{ id: "q1", releases: [{ id: "q2", title: "Rel" }], "artist-credit": [{ artist: { id: "q3" } }] }] } } : { status: 404, json: {} };
await updatePresence();
const lookup = asked.find(x => x[0].includes("musicbrainz.org"));
check("without ids: MusicBrainz is searched, quotes escaped", new URL(lookup[0]).searchParams.get("query"), 'artist:"Band" AND recording:"So \\"x\\"" AND release:"Rel"');
ok("MusicBrainz is told which program asks", /^Cinder /.test(lookup[1]["User-Agent"]));
check("... and its links are used", [send()[0].details_url, send()[0].assets.large_url], ["https://listenbrainz.org/track/q1/", "https://listenbrainz.org/release/q2/"]);

answer = url => url.includes("playing-now") ? listen({ track_name: "Unfound" }) : { status: 503, json: {} };
await updatePresence();
check("MusicBrainz is down: the song shows without links", [send()[0].details, send()[0].details_url], ["Unfound", undefined]);

Object.assign(s, { scrobblerBackend: "listenbrainz-compatible" });
before = asked.length;
await updatePresence();
check("own server without addresses: nobody is asked, nothing is added", [asked.length, send()], [before, []]);
Object.assign(s, { instanceBaseURL: "https://lb.example/", instanceAPIBaseUrl: "https://api.lb.example/" });
await updatePresence();
check("own server: asked there", asked[before][0], "https://api.lb.example/1/user/alice/playing-now");

// Two servers with the same song and no ids: each gives links to itself.
const at = async (site, api) => { Object.assign(s, { instanceBaseURL: site, instanceAPIBaseUrl: api }); await updatePresence(); return send()[0]?.details_url; };
answer = url => url.includes("playing-now") ? listen({ track_name: "Shared" }) : url.includes("musicbrainz.org") ? { status: 200, json: { recordings: [{ id: "q1" }] } } : { status: 404, json: {} };
check("a server's links", await at("https://one.example", "https://api.one.example"), "https://one.example/track/q1/");
stored.set("MusicRichPresence.instanceBaseURL", JSON.stringify("https://two.example"));   // without onChange, as an import does
await updatePresence();
check("another server: its own links, not the kept ones of the first", send()[0].details_url, "https://two.example/track/q1/");
check("back to Discord's default server", await (async () => { s.scrobblerBackend = "listenbrainz"; await updatePresence(); return send()[0].details_url; })(), "https://listenbrainz.org/track/q1/");

// ---- Nothing goes out that was turned off ----
Object.assign(s, { scrobblerBackend: "lastfm", clickableLinks: false, shareUsername: true });
answer = plays(track());
await updatePresence();
ok("the profile button is there", send()[0].buttons.length === 1);
s.shareUsername = false;
check("profile button turned off: the very next presence is without it", send().filter(a => a.buttons || a.metadata), []);
await updatePresence();
check("... and the song is back, without the button", send().map(a => [a.details, a.buttons, a.metadata]), [["Song", undefined, undefined]]);
stored.set("MusicRichPresence.username", JSON.stringify("bob"));
check("a setting changed without onChange: the old activity isn't sent either", send(), []);
s.username = "alice";

// holdFetch(): requests wait until release(); what was asked meanwhile is in `asked`.
const holdFetch = () => {
    let release;
    const gate = new Promise(r => release = r), plain = globalThis.fetch;
    globalThis.fetch = async (...args) => { const res = await plain(...args); await gate; return res; };
    return async () => { globalThis.fetch = plain; release(); await flush(); };
};
s.shareUsername = true;
let letGo = holdFetch(), out = updatePresence();
s.shareUsername = false;
await letGo(); await out;
check("a setting changes while the song is asked for: the answer isn't used", send(), []);

const musicPlays = { scrobblerBackend: "listenbrainz" };
for (const [what, change, undo] of [
    ["the plugin is turned off", () => { on.delete("MusicRichPresence"); C.sync(); }, () => { on.add("MusicRichPresence"); C.sync(); }],
    ["sharing is turned off", () => sharingUpdate(SHARING_OFF, true), () => {}],
    ["the username is removed", () => { s.username = ""; }, () => { s.username = "alice"; }],
    ["another service is chosen", () => { s.scrobblerBackend = "lastfm"; }, () => {}],
    ["you log out", () => C.http("req:POST /auth/logout", "/auth/logout", 0, "{}"), () => {}],
    ["a login begins", () => send([], "online", 2), () => {}],
]) {
    Object.assign(s, musicPlays);
    remote = SHARING_ON;
    ready(SHARING_ON);
    await flush();
    answer = url => url.includes("playing-now") ? listen({ track_name: what }) : { status: 404, json: {} };
    letGo = holdFetch();
    out = updatePresence();
    asked.length = 0;
    const posts = rest.length;
    change();
    remote = null;
    await letGo(); await out;
    check(`${what} while the song is asked for: no lookup follows, nothing is added`,
        [asked.filter(x => !x[0].includes("ws.audioscrobbler")).length, rest.slice(posts).filter(x => x.startsWith("POST")), send()], [0, [], []]);
    undo();
}

// ---- Activity Sharing that is unclear is off ----
Object.assign(s, { scrobblerBackend: "lastfm" });
answer = plays(track());
const cut = [SHARING_OFF.slice(0, 3), b64([0x5a, 2, 0x1a]), b64([0x5a, 4, 0x1a, 2, 0x08]), "", undefined, "?" + SHARING_ON.slice(1), b64([0x5a, 0])];
for (const partial of [false, true]) for (const proto of cut) {
    remote = null;
    ready(SHARING_OFF);
    sharingUpdate(proto, partial);
    await flush();
    await updatePresence();
    check(`turned off, then ${partial ? "a partial" : "a full"} update ${JSON.stringify(proto)}: stays off`, send(), []);
}
ready(SHARING_ON);
await flush();
ok("on", send().length === 1);
sharingUpdate(cut[1]);
check("an unreadable update while on: nothing is added", send(), []);
remote = cut[1];
await updatePresence(); await flush();
check("Discord's answer can't be read either: nothing", send(), []);
remote = SHARING_ON;
await updatePresence(); await flush();
check("Discord says on: added again", send().length, 1);
sharingUpdate(b64([0x5a, 0]));
check("a full update that leaves it out while it is on: still on", send().length, 1);
sharingUpdate(b64([0x5a, 2, 0x1a, 0, 0x5a, 0]));
check("the status twice, off in the first: off", send(), []);
remote = null;
ready(cut[1]);
await flush();
check("READY with settings that can't be read: nothing", send(), []);

// ---- Logging out and other accounts ----
remote = SHARING_ON;
ready(SHARING_ON);
await flush();
ok("on again", send().length === 1);
asked.length = 0;
check("a login's presence has no song: the account isn't known", send([], "online", 2), []);
check("... nor the presences before READY", send(), []);
before = rest.length;
await updatePresence();
check("... and nobody is asked for anything", [asked.length, rest.length], [0, before]);
ready(SHARING_OFF, "2");
await flush();
check("the other account doesn't share: nothing", [UserStore.getCurrentUser().id, send()], ["2", []]);
ready(SHARING_ON, "1");
await flush();
ok("the first one again", send().length === 1);
C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
asked.length = 0; before = rest.length;
await updatePresence();
check("logged out: nothing is added, nobody is asked", [send(), asked.length, rest.length], [[], 0, before]);
ready(SHARING_ON);
await flush();

// ---- Every event in every state ----
await sharingTable({
    two: on => { twoConnected = on; },
    arrive: numbers => { arrived = numbers; },
    sole: (numbers, me = null) => { sole = numbers; meId = me; },
    wait: ms => { later += ms; C.tick(); },
    C, check, flush,
    answers: { get value() { return remote; }, set value(v) { remote = v; }, get held() { return held; }, set held(v) { held = v; } },
    added: status => send([], status).length === 1,
    toggle: () => { on.delete("MusicRichPresence"); C.sync(); on.add("MusicRichPresence"); C.sync(); },
    login: op => op === 2 ? send([], "online", 2) : C.intercept("send:6", JSON.stringify({ op: 6, d: { token: "t", session_id: "s", seq: 1 } })) ? ["changed"] : [],
    tick: updatePresence,
});
ready(SHARING_ON);
await flush();

// ---- Off ----
ok("it was there before", send().length === 1);
on.delete("MusicRichPresence"); C.sync();
check("plugin off: nothing is added", send(), []);
on.add("MusicRichPresence"); C.sync();
check("on again: nothing before the song and the setting are known", send(), []);

done();
