// Node test: AutoDNDWhilePlaying. As Vencord, it changes the synced status setting while a game is
// detected and puts it back after: a "Playing" activity in the presence Phoenix sends (op 3,
// IDENTIFY) is the detector, the presence itself goes out unchanged, and the status is set with
// PATCH /users/@me/settings-proto/1 once the state has settled for 3 s.
// Run: node runtime/test/autodndwhileplaying_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let now = 1000;
const patches = [], logs = [];
let signedIn = "1", restAs = null;   // whose requests go out: the account signed in, or (between two) another
let hold = null, broken = false;   // hold(url): requests whose answer waits for letGo(); broken: no network
const held = [];
let enabled = true, remote = null;   // remote: the status GET settings-proto/1 answers with (undefined: no settings at all)
let whole = null;   // ... or all of the settings (base64)
let accounts = 1, gone = null, bar = true;   // connected accounts, one that isn't any more, and whether there is a notice bar
const notices = [], toasts = [];
const C = bootCinder({
    changesHeld: () => accounts > 1, accountConnected: id => id !== gone,
    noticeShow: (id, text) => bar && !!notices.push(text), noticeClear: () => { }, toast: text => !!toasts.push(text),
    now: () => now, pluginEnabled: () => enabled, log: (level, msg) => logs.push(String(msg)),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url, body) => {
        patches.push(`${method} ${url} ${body}`);
        if (method === "PATCH" && accounts === 1 && !broken && url.endsWith("/settings-proto/1")) whole = JSON.parse(body).settings;
        const res = method === "GET" && url === "/users/@me" ? { id: restAs ?? signedIn } : method === "GET" && url === "/users/@me/settings-proto/1" ? { settings: whole ?? (remote === undefined ? undefined : proto(remote ?? "online")) } : method === "PATCH" ? { settings: whole } : {};
        if (method !== "GET" && accounts > 1) { setImmediate(() => globalThis.__cinderRestDone(id, "0", "", "not sure yet which account this is")); return true; }
        const answer = () => globalThis.__cinderRestDone(id, broken ? "0" : "200", broken ? "" : JSON.stringify(res), broken ? "no network" : "");
        if (hold?.(url)) held.push(answer); else setImmediate(answer);
        return true;
    },
}, { allowErrors: /Failed to ask Discord before a status change/ });   // (the test without a network)
const { default: Plugin, statusOf, timesOf, withStatus } = await bundle("plugins/autoDndWhilePlaying/index.tsx");
C.sync();

const b64 = bytes => Buffer.from(bytes).toString("base64");
const proto = status => withStatus("", status);
const GAME = { type: 0, name: "osu!", application_id: "367827983903490050" };
const CUSTOM = { type: 4, name: "Custom Status", state: "hi" };
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
// Discord's settings have this status now: as this plugin set it, or else picked just now.
const has = status => {
    if (status && statusOf(whole ?? "") !== status) { remote = status; whole = null; }
    return status && (whole ?? proto(status));
};
// Phoenix sends a presence: what goes out ("same" = unchanged).
const presence = async (status, activities) => {
    const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since: 0, activities, afk: false } }));
    await flush();
    return r ? "changed" : "same";
};
// Time passes (Cinder's timers), then the REST calls settle. Returns the statuses PATCHed meanwhile.
const after = async ms => {
    patches.length = 0;
    now += ms; C.tick(); await flush(); await flush();
    // (Cinder's own stores GET settings-proto/2 now and then: not the plugin's.)
    // Nor is the read right before each change listed: it belongs to the change.
    const list = patches.filter(p => p.startsWith("PATCH ") || p.startsWith("GET /users/@me/settings-proto/1"));
    return list.filter((p, i) => !(p.startsWith("GET ") && list[i + 1]?.startsWith("PATCH "))).map(p => p.startsWith("GET ") ? "GET" : p).map(p => { const m = /^PATCH \/users\/@me\/settings-proto\/1 (.*)$/.exec(p); return m ? statusOf(JSON.parse(m[1]).settings) : p; });
};
const patched = list => list.filter(x => x !== "GET");
const setting = (status, partial = false) => C.flux("USER_SETTINGS_PROTO_UPDATE", JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE",
    d: { settings: { type: 1, proto: has(status) ?? "" }, partial } }));

// The proto: PreloadedUserSettings.status (11) > status (1, a StringValue) > value (1).
check("encode dnd: 5a 07 0a 05 0a 03 'dnd'", proto("dnd"), b64([0x5a, 7, 0x0a, 5, 0x0a, 3, 0x64, 0x6e, 0x64]));
check("encode online", proto("online"), b64([0x5a, 10, 0x0a, 8, 0x0a, 6, ...Buffer.from("online")]));
check("read it back, and among other settings (a varint, another message, a fixed64 before it)",
    [statusOf(proto("idle")), statusOf(b64([0x08, 0x96, 0x01, 0x12, 2, 0x0a, 0, 0x19, 1, 2, 3, 4, 5, 6, 7, 8, ...Buffer.from(proto("invisible"), "base64")]))], ["idle", "invisible"]);
check("read: no status in it, or not a proto", [statusOf(b64([0x12, 2, 0x0a, 0])), statusOf("!!"), statusOf(b64([0x5a, 9]))], [undefined, undefined, undefined]);

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1" }, user_settings_proto: proto("online"), guilds: [] } }));
check("a game starts: the presence goes out unchanged", await presence("online", [CUSTOM, GAME]), "same");
check("nothing for 3 s (it may still flap)", await after(2000), []);
check("then the status setting becomes dnd", await after(1000), ["dnd"]);
setting("dnd");
check("Phoenix's next presence (now dnd, still playing): nothing more", [await presence("dnd", [GAME]), await after(5000)], ["same", []]);
await presence("dnd", [CUSTOM]);
check("the game stops: online put back after 3 s", await after(3000), ["online"]);
setting("online");

await presence("online", [GAME]);
await after(1000);
await presence("online", []);
check("a game for 1 s (flapping): nothing set", await after(5000), []);

setting("invisible");
await presence("invisible", [GAME]);
check("invisible: left alone", await after(3000), []);
await presence("invisible", []);
check("and nothing to put back", await after(3000), []);

setting("dnd");
await presence("dnd", [GAME]);
check("already dnd: nothing set", await after(3000), []);
await presence("dnd", []);
check("and dnd stays after", await after(3000), []);

setting("online");
await presence("online", [GAME]);
check("online again, a game: dnd", await after(3000), ["dnd"]);
setting("dnd");
setting("idle");
await presence("idle", []);
check("idle picked while playing: not put back to online (as Vencord)", await after(3000), []);

setting(null, true);
await presence("idle", [GAME]);
check("a partial update without the status keeps the known one (idle → dnd)", await after(3000), ["dnd"]);
setting("dnd");
await presence("dnd", []);
await after(3000);
setting("idle");

Plugin.settings.store.statusToSet = "invisible";
check("IDENTIFY counts too (reconnect while playing), but not before READY",
    [C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status: "idle", since: 0, activities: [GAME], afk: false } } })) || "same", await after(3000)], ["same", []]);
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1" }, guilds: [] } }));
check("... then it does; status to set: invisible", await after(3000), ["invisible"]);

// Phoenix identifies with its cached settings version, so READY often has no settings proto.
const restart = () => { enabled = false; C.syncOne("AutoDNDWhilePlaying"); enabled = true; C.syncOne("AutoDNDWhilePlaying"); };
Plugin.settings.store.statusToSet = "dnd";
restart();
check("switched off while it holds the status: idle put back, once it is sure whose it is", await after(0), ["idle"]);
logs.length = 0;
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1" }, guilds: [] } }));
check("READY without the proto: logged, nothing fetched yet", [logs.some(l => l.includes("READY has no userSettingsProto")), await after(0)], [true, []]);
remote = "idle"; whole = null;
await presence("idle", [GAME]);
check("a game: the setting is fetched, then set (idle -> dnd)", await after(3000), ["GET", "dnd"]);
check("logged: first presence, playing, fetched, the change and its result",
    ["first presence (op 3): activity types 0", "playing (op 3, activity types 0)", "status setting fetched: idle", "playing: idle -> dnd", "status set to dnd (HTTP 200)"]
        .map(w => logs.some(l => l.includes(w))), [true, true, true, true, true]);
await presence("dnd", []);
check("and idle put back after, with no second fetch", await after(3000), ["idle"]);

restart();
remote = undefined; whole = null;
await presence("online", [GAME]);
check("settings-proto/1 without a status in it: nothing set, logged", [await after(3000), logs.some(l => l.includes("status setting still not known"))], [["GET"], true]);
remote = "online"; whole = null;
await presence("online", []);
check("fetched again on the next change (the game stopped: nothing to put back)", await after(3000), ["GET"]);
await presence("online", [GAME]);
check("then known: the next game sets dnd without fetching", await after(3000), ["dnd"]);

restart();
setting("invisible");
await presence("invisible", [GAME]);
check("an update before the game: no fetch needed", await after(3000), []);

// Turned off while it holds the status: put back then (Vencord leaves it, and after a restart the
// first status update made it forget what to put back, so dnd stayed).
restart();
setting("online");
await presence("online", [GAME]);
check("a game: dnd", await after(3000), ["dnd"]);
setting("dnd");
patches.length = 0;
enabled = false; C.syncOne("AutoDNDWhilePlaying");
await flush(); await flush();
check("turned off while playing: online put back", patches.filter(p => p.startsWith("PATCH ")).map(p => statusOf(JSON.parse(p.slice(p.indexOf("{"))).settings)), ["online"]);
setting("online");
enabled = true; C.syncOne("AutoDNDWhilePlaying");
await presence("online", []);
check("on again, the game stops: nothing more", await after(3000), []);

// ---- another account signs in while a game runs: nothing of the old one's status is used for it
const ready = (id, status) => { signedIn = id; return C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, user_settings_proto: has(status), guilds: [] } })); };
const identify = async (status, activities) => {
    C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status, since: 0, activities, afk: false } } }));
    await flush();
};
const playingAs = async id => {   // account id is online, a game sets it to dnd
    restart(); ready(id, "online");
    await presence("online", []);
    await presence("online", [GAME]);
    const set = await after(3000);
    setting("dnd");
    return set;
};
check("account 1 plays: dnd", await playingAs("1"), ["dnd"]);
remote = "invisible"; whole = null;
ready("2");
await presence("invisible", []);
check("account 2 without a game: account 1's status is not put back on it", (await after(3000)).filter(x => x !== "GET"), []);
await presence("invisible", [GAME]);
check("account 2 is invisible: a game leaves it alone", (await after(3000)).filter(x => x !== "GET"), []);

check("account 1 again", await playingAs("1"), ["dnd"]);
await identify("idle", [GAME]);
ready("2", "idle");
check("account 2 signs in with the game running: its own status is changed", await after(3000), ["dnd"]);
setting("dnd");
await presence("dnd", []);
check("and its own put back", await after(3000), ["idle"]);

check("account 1 once more", await playingAs("1"), ["dnd"]);
await presence("dnd", []);   // the game ends: its status would be put back in 3 s
ready("2", "idle");
check("a switch while that waits: nothing is written", await after(3000), []);

// A status asked for as account 1, answered when 2 is in.
restart(); remote = "online"; whole = null; ready("1");
await presence("online", [GAME]);
now += 3000; C.tick();   // asks, the answer comes a moment later
ready("2");
check("an answer for the account before is dropped", await after(3000), []);

check("account 1, and a reconnect of it", [await playingAs("1"), (ready("1", "dnd"), await presence("dnd", []), await after(3000))], [["dnd"], ["online"]]);

// READY can take longer than the 3 s: until it is there nobody knows whose status it would be.
check("account 1 plays, then signs out", await playingAs("1"), ["dnd"]);
await identify("invisible", []);
check("account 2's sign-in without a game, READY is slow: nothing is written", await after(3000), []);
await presence("invisible", []);
check("... nor for a presence meanwhile", await after(10000), []);
ready("2", "invisible");
check("... nor after READY", await after(3000), []);

check("a decision is due when account 2 signs in", [await playingAs("1"), await presence("dnd", [])], [["dnd"], "same"]);
await identify("invisible", []);
check("... it waits for READY", await after(3000), []);
ready("2", "invisible");
check("... and is dropped for another account", await after(3000), []);

check("a reconnect of account 1 while a decision is due", [await playingAs("1"), await presence("dnd", [])], [["dnd"], "same"]);
await identify("dnd", []);
check("... it waits for READY", await after(3000), []);
ready("1", "dnd");
check("... and is made then", await after(3000), ["online"]);

check("the game ends while account 1 is away", await playingAs("1"), ["dnd"]);
await identify("dnd", []); ready("1", "dnd");
check("... its status is put back after READY", await after(3000), ["online"]);

check("the game ends as account 1 signs out", [await playingAs("1"), await presence("dnd", [])], [["dnd"], "same"]);
restAs = "2";
check("requests go out as account 2 already, before its sign-in is seen: nothing is written", patched(await after(3000)), []);
restAs = null; ready("2", "invisible");
check("... nor later", await after(3000), []);

check("switched off between sign-in and READY", [await playingAs("1"), (await identify("idle", []), patches.length = 0, enabled = false, C.syncOne("AutoDNDWhilePlaying"), await flush(), patches.filter(p => p.startsWith("PATCH ")).length)], [["dnd"], 0]);
enabled = true; C.syncOne("AutoDNDWhilePlaying");

check("switched off after a switch", [await playingAs("1"), (ready("2", "idle"), patches.length = 0, enabled = false, C.syncOne("AutoDNDWhilePlaying"), await flush(), patches.filter(p => p.startsWith("PATCH ")).length)], [["dnd"], 0]);

// ---- answers that come late: a decision changes nothing until it is written, and doesn't count when the
// login or your choice changed since
const letGo = async () => { hold = null; for (const f of held.splice(0)) f(); await flush(); };
const written = () => patches.filter(p => p.startsWith("PATCH ")).map(p => statusOf(JSON.parse(p.slice(p.indexOf("{"))).settings));
const whose = u => u === "/users/@me";
const gameEnds = async () => { const set = await playingAs("1"); await presence("dnd", []); return set; };   // online is due back

check("account 1's game ends", await gameEnds(), ["dnd"]);
hold = whose; await after(3000);
await identify("dnd", []); await letGo();
ready("1", "dnd");
check("a reconnect while Discord is asked whose requests these are: online is put back after READY", patched(await after(3000)), ["online"]);

check("the same, but READY is there before the answer", await gameEnds(), ["dnd"]);
hold = whose; await after(3000);
await identify("dnd", []); ready("1", "dnd"); patches.length = 0; await letGo();
check("... the old answer writes nothing", written(), []);
check("... the new decision does, once", patched(await after(3000)), ["online"]);

restart(); ready("1", "online");
await presence("online", [GAME]);
hold = whose; await after(3000);
await identify("online", [GAME]); await letGo(); ready("1", "online");
check("a reconnect as the game's status is about to be set: set after READY", patched(await after(3000)), ["dnd"]);
setting("dnd"); await presence("dnd", []);
check("... and online put back", patched(await after(3000)), ["online"]);

for (const pick of ["invisible", "idle", "online"]) {
    restart(); ready("1", "idle"); await presence("idle", [GAME]); await after(3000); setting("dnd"); await presence("dnd", []);
    hold = whose; await after(3000);
    setting(pick); patches.length = 0; await letGo();
    check(`${pick} picked while Discord is asked, a status due back: not overwritten`, [written(), patched(await after(3000))], [[], []]);
    await presence(pick, [GAME]);
    check(`... and it is the one to start from at the next game`, patched(await after(3000)), pick === "invisible" ? [] : ["dnd"]);
}
restart(); ready("1", "online"); await presence("online", [GAME]);
hold = whose; await after(3000);
setting("invisible"); patches.length = 0; await letGo();
check("invisible picked while the game's status is about to be set: not overwritten", [written(), patched(await after(3000))], [[], []]);

check("invisible is in the presence, the setting isn't back from Discord yet", await gameEnds(), ["dnd"]);
hold = whose; await after(3000);
await presence("invisible", []); patches.length = 0; await letGo();
check("... nothing is written", [written(), patched(await after(3000))], [[], []]);
setting("invisible");

check("another setting changes while Discord is asked", await gameEnds(), ["dnd"]);
hold = whose; await after(3000);
setting(null, true); setting("dnd"); patches.length = 0; await letGo();
check("... that is no choice: online is put back", written(), ["online"]);

check("the game begins again while Discord is asked", await gameEnds(), ["dnd"]);
hold = whose; await after(3000);
await presence("dnd", [GAME]); patches.length = 0; await letGo();
check("... stays on dnd", [written(), patched(await after(3000))], [[], []]);
await presence("dnd", []);
check("... and online comes back at its end", patched(await after(3000)), ["online"]);

// To account 1 and back before its READY, while account 2's setting is being fetched.
restart(); ready("2");
remote = "idle"; whole = null; restAs = "1";                    // the request goes out as 1 already: 1's setting
await presence("online", [GAME]);
hold = u => u.includes("settings-proto"); await after(3000);
await identify("online", [GAME]); await letGo();
restAs = null; remote = "online"; whole = null;
await identify("online", [GAME]); ready("2");
const setOn2 = patched(await after(3000));
setting("dnd"); await presence("dnd", []);
check("to another account and back while the setting is fetched: 2 gets back what was its own", [setOn2, patched(await after(3000))], [["dnd"], ["online"]]);

restart(); ready("2");
remote = "idle"; whole = null; restAs = "1";
await presence("online", [GAME]);
check("fetched as somebody else, answered before the sign-in: not taken", patched(await after(3000)), []);
restAs = null; remote = "online"; whole = null;
await identify("online", [GAME]); ready("2");
const own = patched(await after(3000));
setting("dnd"); await presence("dnd", []);
check("... back on 2: its own", [own, patched(await after(3000))], [["dnd"], ["online"]]);

check("switched off while it holds the status", await playingAs("1"), ["dnd"]);
hold = whose; patches.length = 0;
enabled = false; C.syncOne("AutoDNDWhilePlaying"); await flush();
setting("invisible"); await letGo();
check("... and invisible picked while Discord is asked: not overwritten", written(), []);
enabled = true; C.syncOne("AutoDNDWhilePlaying");
check("switched off while Discord is asked", await gameEnds(), ["dnd"]);
hold = whose; await after(3000);
enabled = false; C.syncOne("AutoDNDWhilePlaying"); patches.length = 0; await letGo();
check("... put back, once", written(), ["online"]);
enabled = true; C.syncOne("AutoDNDWhilePlaying");

check("no network as the game ends", await gameEnds(), ["dnd"]);
broken = true;
check("... nothing is written", patched(await after(3000)), []);
broken = false;
await identify("dnd", []); ready("1", "dnd");
check("... and online put back once connected again", patched(await after(3000)), ["online"]);

// To another account and back at every step.
for (const [name, step] of Object.entries({
    "right after the game began": async () => { await presence("online", [GAME]); },
    "in the 3 s": async () => { await presence("online", [GAME]); now += 1500; C.tick(); await flush(); },
    "when it is set": async () => { await presence("online", [GAME]); await after(3000); setting("dnd"); },
    "right after the game ended": async () => { await presence("online", [GAME]); await after(3000); setting("dnd"); await presence("dnd", []); },
    "when it is put back": async () => { await presence("online", [GAME]); await after(3000); setting("dnd"); await presence("dnd", []); await after(3000); setting("online"); },
})) for (const slow of [0, 10000]) {
    restart(); restAs = null; ready("1", "online"); await presence("online", []); await step();
    patches.length = 0; restAs = "2"; await identify("idle", []); await after(slow);
    const before = written();
    restAs = null; ready("2", "idle"); const on2 = patched(await after(3000));
    await identify("online", []); ready("1", "online");
    check(`a switch ${name}, READY after ${slow} ms, and back: nothing is written`, [before, on2, patched(await after(3000))], [[], [], []]);
}

// ---- two accounts connected at once: no status can be changed, which is said, and made up for after
hold = null; broken = false; restAs = null;
const connected = async n => { accounts = n; C.accountsChanged(); await flush(); await flush(); };
const fresh = async (id, status, to) => {
    accounts = 1; gone = null; restAs = null; C.accountsChanged();
    Plugin.settings.store.statusToSet = to;
    restart(); ready(id, status); await presence(status, []); await after(3000);
    notices.length = toasts.length = logs.length = 0;
};
const sent = () => patches.filter(p => p.startsWith("PATCH ")).length;

await fresh("1", "online", "invisible");
await connected(2);
await presence("online", [GAME]);
check("two accounts, a game, invisible to set: not even tried", patched(await after(3000)), []);
check("... it says that you are still visible, in the bar", [notices.length, notices[0]?.startsWith("You are still visible to others:"), toasts.length], [1, true, 0]);
await presence("online", []); await after(3000); await presence("online", [GAME]); await after(3000);
check("... once", notices.length, 1);
check("... with no id in the log", logs.some(l => /which account this is/.test(l)) && !logs.some(l => /"1"|account 1/.test(l)), true);
await connected(1);
check("one is left: invisible now", patched(await after(3000)), ["invisible"]);
setting("invisible"); await presence("invisible", []);
check("... and online after the game", patched(await after(3000)), ["online"]);
setting("online");
await connected(2); notices.length = 0;
await presence("online", [GAME]); await after(3000);
check("the next time it is said again", notices.length, 1);

await fresh("1", "online", "dnd");
await presence("online", [GAME]);
check("a game: dnd", patched(await after(3000)), ["dnd"]);
setting("dnd"); await connected(2);
await presence("dnd", []);
check("two accounts as the game ends: online isn't put back, and it says so",
    [patched(await after(3000)), notices.length, /put your status back to Online/.test(notices[0])], [[], 1, true]);
await connected(1);
check("... it is when one is left", patched(await after(3000)), ["online"]);

await fresh("1", "online", "dnd");
await presence("online", [GAME]); hold = whose; await after(3000);
accounts = 2; patches.length = 0; await letGo();   // the second one came between the question and the change
check("refused as it is written: said, in the same words", [sent(), notices.length, /couldn't set Do Not Disturb/.test(notices[0])], [1, 1, true]);
await connected(1);
check("... and not believed: set when one is left", patched(await after(3000)), ["dnd"]);
setting("dnd"); await presence("dnd", []);
check("... with online to put back", patched(await after(3000)), ["online"]);

const heldBy1 = async () => {   // account 1 is on dnd for a game, 2 signs in beside it
    await fresh("1", "online", "dnd");
    await presence("online", [GAME]); await after(3000); setting("dnd");
    await connected(2); ready("2", "idle"); await presence("idle", []);
    return patched(await after(3000));
};
check("another account signs in beside it: nothing is written", await heldBy1(), []);
gone = "2"; restAs = "1"; remote = "dnd"; whole = null;
await connected(1);
check("... it leaves again: the first one gets its online back", patched(await after(3000)), ["online"]);

check("the same", await heldBy1(), []);
gone = "2"; restAs = "2"; remote = "idle"; whole = null;
await connected(1);
check("... requests still go out as the one that is gone: nothing is written", patched(await after(3000)), []);
restAs = "1"; remote = "dnd"; whole = null;
check("... until they don't", [patched(await after(30000)), patched(await after(3000))], [[], ["online"]]);

check("the same once more", await heldBy1(), []);
gone = "1"; restAs = "2"; remote = "idle"; whole = null;
await connected(1);
check("... the first one leaves: its status isn't put on the second one", [patched(await after(3000)), patched(await after(30000 * 12))], [[], []]);

await fresh("1", "online", "dnd");
await connected(2); ready("2", "idle"); await presence("idle", []); await presence("idle", [GAME]);
check("the second one's game, two accounts", patched(await after(3000)), []);
gone = "2"; restAs = "2"; remote = "idle"; whole = null;
await connected(1);
check("... it is gone, but requests still go out as it: nothing is written", patched(await after(3000)), []);
restAs = "1"; remote = "online"; whole = null;
check("... then the game counts for the one that is left", [patched(await after(30000)), patched(await after(3000))], [[], ["dnd"]]);

check("and again", await heldBy1(), []);
gone = "2"; restAs = "1"; remote = "invisible"; whole = null;
await connected(1);
check("... a status picked meanwhile is kept", patched(await after(3000)), []);

check("switched off while it holds the first one's status", await heldBy1(), []);
notices.length = patches.length = 0;
enabled = false; C.syncOne("AutoDNDWhilePlaying"); await flush();
check("... two accounts: it says what you have to do", [sent(), notices.length, /Please change it yourself/.test(notices[0])], [0, 1, true]);
enabled = true; C.syncOne("AutoDNDWhilePlaying");
check("switched off when only the second one is left", await heldBy1(), []);
gone = "1"; restAs = "2"; accounts = 1; patches.length = 0;
enabled = false; C.syncOne("AutoDNDWhilePlaying"); await flush(); await flush();
check("... nothing is written on it", sent(), 0);
enabled = true; C.syncOne("AutoDNDWhilePlaying");

bar = false;
await fresh("1", "online", "invisible");
await connected(2); await presence("online", [GAME]); await after(3000);
check("without a notice bar: a toast", [toasts.length, toasts[0]?.startsWith("You are still visible to others:")], [1, true]);

// ---- Discord resets what is missing from the group of settings it is sent (docs.discord.food, "Modify User Settings
// Proto"): the custom status and whether activity is shared are in the status' group, and so are its times
bar = true;
{
    const varint = n => { const o = []; while (n > 127) { o.push(n % 128 | 128); n = Math.floor(n / 128); } return [...o, n]; };
    const msg = (no, body) => [no << 3 | 2, ...varint(body.length), ...body];
    const fixed = (no, n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return [no << 3 | 1, ...b]; };
    const CUSTOM_STATUS = msg(2, [...msg(1, [...Buffer.from("höhö")]), ...fixed(2, 1234567890123456789n), ...fixed(4, 1999999999999)]);
    const NOT_SHARED = msg(3, [8, 0]), LATER = [0x32, 1, 7];   // show_current_game off; a field of tomorrow's
    const group = (status, expires, created) => msg(11, [...msg(1, msg(1, [...Buffer.from(status)])), ...CUSTOM_STATUS, ...NOT_SHARED, ...expires ? fixed(4, expires) : [], ...created ? msg(5, [8, ...varint(created)]) : [], ...LATER]);
    const other = msg(1, [8, 5]);   // another group
    const sentWhole = () => patches.filter(p => p.startsWith("PATCH ")).map(p => JSON.parse(p.slice(p.indexOf("{"))).settings);
    const contains = (settings, part) => Buffer.from(settings, "base64").includes(Buffer.from(part));
    const kept = s => [CUSTOM_STATUS, NOT_SHARED, LATER].map(p => contains(s, p));
    const game = async (status, expires, created) => {
        await fresh("1", status, "dnd");
        whole = b64([...other, ...group(status, expires, created)]);
        await presence(status, [GAME]); await after(3000);
        const [set] = sentWhole();
        setting("dnd");
        if (set) whole = b64([...other, ...Buffer.from(set, "base64")]);
        return set;
    };
    const ends = async () => { await presence("dnd", []); await after(3000); return sentWhole()[0]; };

    const soon = Date.now() + 3600000;
    const set = await game("idle", soon, 1700000000000);
    check("a game: the custom status, activity sharing and an unknown field are sent back as they were", [statusOf(set), kept(set)], ["dnd", [true, true, true]]);
    check("... dnd is for good, from now on, and other groups aren't sent", [timesOf(set).expires, timesOf(set).created.length > 2, contains(set, other)], [0, true, false]);
    const back = await ends();
    check("... after it: idle, until when it was set to, since when it was, and the rest again",
        [statusOf(back), timesOf(back), kept(back)], ["idle", { expires: soon, created: msg(5, [8, ...varint(1700000000000)]) }, [true, true, true]]);

    await game("idle", Date.now() - 1000, 1700000000000);
    const over = await ends();
    check("idle was only until some time during the game: online", [statusOf(over), timesOf(over).expires, kept(over)], ["online", 0, [true, true, true]]);

    await game("idle", soon, 1700000000000);
    patches.length = 0; enabled = false; C.syncOne("AutoDNDWhilePlaying"); await flush(); await flush();
    const off = sentWhole()[0];
    check("switched off while playing: the same", [statusOf(off), timesOf(off).expires, kept(off)], ["idle", soon, [true, true, true]]);
    enabled = true; C.syncOne("AutoDNDWhilePlaying");

    for (const [name, bad] of [["can't be read", b64([0x5a, 9, 1])], ["are missing", undefined]]) {
        whole = null; await fresh("1", "online", "dnd");
        remote = bad === undefined ? undefined : null; whole = bad ?? null;
        await presence("online", [GAME]);
        check(`the settings ${name}: nothing is written`, patched(await after(3000)), []);
        remote = "online"; whole = null;
    }
}

// ---- game rules (Vencord's)
{
    remote = "online"; whole = null;
    const S = Plugin.settings.store;
    const A = { type: 0, name: "Alpha", application_id: "100" }, B = { type: 0, name: "Beta", application_id: "200" }, NO_ID = { type: 0, name: "Gamma" };
    const start = async rules => { S.gameRules = {}; await fresh("1", "online", "dnd"); S.gameRules = rules; };
    const plays = async (...games) => { await presence(lastSet, games); const w = patched(await after(3000)); if (w.length) setting(lastSet = w.at(-1)); return w; };
    let lastSet = "online";
    const begin = async rules => { lastSet = "online"; await start(rules); };
    const set = (name, key) => ({ [key]: { name, rule: "set" } }), block = (name, key) => ({ [key]: { name, rule: "block" } });

    await begin(block("Alpha", "100"));
    check("a blocked game: nothing", await plays(A), []);
    check("... another one beside it: still nothing", await plays(A, B), []);
    check("... only the other one: dnd", await plays(B), ["dnd"]);
    check("... the blocked one starts beside it: online again", await plays(B, A), ["online"]);

    await begin(set("Alpha", "100"));
    check("one game set to change it: another one doesn't", await plays(B), []);
    check("... it does, also beside another", await plays(B, A), ["dnd"]);
    check("... and it is put back when it ends", await plays(B), ["online"]);

    await begin(block("Gamma", "exe:Gamma"));
    check("a rule from Vencord with another key: by the name", await plays(NO_ID), []);

    await begin({});
    check("no rules: dnd", await plays(B), ["dnd"]);
    S.gameRules = block("Beta", "200");
    check("blocked while it runs: online again", patched(await after(3000)), ["online"]);
    setting("online");
    S.gameRules = {};
    check("back on Default while it runs: dnd", patched(await after(3000)), ["dnd"]);
    setting("dnd");
    S.statusToSet = "idle";
    check("another status chosen while it runs: that one", patched(await after(3000)), ["idle"]);
    setting("idle"); lastSet = "idle";
    check("... and online after it", await plays(), ["online"]);
    enabled = false; C.syncOne("AutoDNDWhilePlaying");
    S.gameRules = block("Beta", "200"); S.statusToSet = "dnd";
    check("changed while the plugin is off: nothing", patched(await after(3000)), []);
    enabled = true; C.syncOne("AutoDNDWhilePlaying");
    S.gameRules = "broken";
    lastSet = "online"; setting("online"); await presence("online", []);
    check("rules that aren't any: as without", await plays(B), ["dnd"]);
    check("the games that were seen are kept, each once", S.gamesSeen.map(g => `${g.key} ${g.name}`).sort(), ["100 Alpha", "200 Beta", `${GAME.application_id} osu!`, "Gamma Gamma"]);
}

done();
