// Node test: @api/UserSettings, Discord's own settings as Vencord's plugins read and change them, with made-up
// answers. Run: node runtime/test/usersettings_test.mjs (needs tools/npm install).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const rest = [], logs = [];
const C = bootCinder({
    now: () => 1000, log: (level, text) => logs.push(text),
    rest: (id, method, url, body) => { if (url.endsWith("/1")) rest.push({ id, method, url, body }); return true; },
}, { allowErrors: /^your Discord settings/ });
const [{ getUserSetting, getUserSettingLazy }] = await bundle(["@api/UserSettings"]);
C.sync();
const settle = async () => { for (let i = 0; i < 6; i++) { C.tick(); await new Promise(r => setImmediate(r)); } };
const answer = async (body, status = 200) => { const r = rest.find(x => !x.done); r.done = true; globalThis.__cinderRestDone(r.id, status, JSON.stringify(body), status === 200 ? "" : "HTTP " + status); await settle(); return r; };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const b64 = (...bytes) => Buffer.from(bytes).toString("base64");
const login = (id, proto) => flux("READY", { user: { id, username: "alice" }, session_id: "s", users: [], guilds: [], private_channels: [], relationships: [], user_settings_proto: proto });
const bytes = r => [...Buffer.from(JSON.parse(r.body).settings, "base64")];

// status { status: "dnd", 2: a custom status, showCurrentGame: false }, 6 { 17: true }, 13 { 2: 1 }
const STATUS = [0x5a, 14, 0x0a, 5, 0x0a, 3, 0x64, 0x6e, 0x64, 0x12, 3, 0x0a, 1, 0x78, 0x1a, 0];
const ALL = b64(...STATUS, 0x32, 5, 0x8a, 1, 2, 8, 1, 0x6a, 2, 0x10, 1);
const status = getUserSetting("status", "status"), game = getUserSetting("status", "showCurrentGame");
const compact = getUserSetting("textAndImages", "messageDisplayCompact"), developer = getUserSetting("appearance", "developerMode");
const now = () => [status, game, compact, developer].map(s => s.getSetting() ?? null);

check("before a login nothing is known, and nothing is asked", [now(), rest.length], [[null, null, null, null], 0]);
login("1", ALL);
check("what Discord said at the login", [now(), rest.length], [["dnd", false, true, true], 0]);
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 1, proto: b64(0x32, 5, 0x8a, 1, 2, 8, 0) }, partial: true });
check("a change of one group leaves the others", now(), ["dnd", false, false, true]);
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 2, proto: ALL }, partial: false });
check("... and the other settings message is not this one", now(), ["dnd", false, false, true]);

let saved = game.updateSetting(old => !old);
await settle();
check("a change reads the group first", rest.map(r => [r.method, r.url]), [["GET", "/users/@me/settings-proto/1"]]);
await answer({ settings: ALL });
const patch = rest.at(-1);
check("... and sends it with the custom status and the rest as they were", [patch.method, bytes(patch)], ["PATCH", [0x5a, 16, 0x0a, 5, 0x0a, 3, 0x64, 0x6e, 0x64, 0x12, 3, 0x0a, 1, 0x78, 0x1a, 2, 8, 1]]);
await answer({});
await saved;
check("... then it is the new one", now()[1], true);

let failed = "";
saved = status.updateSetting("idle").catch(() => { failed = "failed"; });
await settle();
await answer({}, 500);
await saved;
check("a change that Discord refuses fails", [failed, now()[0]], ["failed", "dnd"]);
login("2", ALL);
saved = game.updateSetting(true).catch(() => { failed = "other"; });
await settle();
login("3", b64());
await answer({ settings: ALL });
await saved;
check("a login in between: nothing is sent for it", [failed, rest.filter(r => r.method === "PATCH").length], ["other", 1]);
check("... and without a word of Discord's it is the default", now(), ["online", true, false, false]);

const unknown = getUserSettingLazy("made", "up");
await settle();
check("a setting Cinder has no place for", [unknown.getSetting() ?? null, await unknown.updateSetting(1).catch(() => "failed"), logs.filter(l => l.includes("made.up: not available")).length], [null, "failed", 1]);

done();
