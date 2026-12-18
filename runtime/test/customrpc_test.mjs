// Node test: CustomRPC's Activity Sharing (the synced setting status.showCurrentGame), which
// decides whether its activity is added to the presence Phoenix sends. It comes from READY, or,
// when READY has no settings proto (Phoenix identifies with its cached settings version), from GET
// /users/@me/settings-proto/1; later USER_SETTINGS_PROTO_UPDATEs change it. Run: node
// runtime/test/customrpc_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-customrpc-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { settings, activitySharingEnabled } from ${JSON.stringify(path.join(R, "plugins/customRPC/index.tsx"))};`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error" });

const stored = new Map();
const gets = [];
let remote = null;      // the proto GET settings-proto/1 answers with (null: no settings in the answer)
let held = null;        // when set, the GET's answer waits until release()
globalThis.__native = new Proxy({
    now: () => Date.now(), pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        const answer = () => globalThis.__cinderRestDone(id, "200", JSON.stringify(remote === null ? {} : { settings: remote }), "");
        if (method === "GET" && url === "/users/@me/settings-proto/1") {
            gets.push(url);
            if (held) held.push(answer); else setImmediate(answer);
        } else setImmediate(() => globalThis.__cinderRestDone(id, "200", "{}", ""));
        return true;
    },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { settings, activitySharingEnabled } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
const b64 = bytes => Buffer.from(bytes).toString("base64");
// PreloadedUserSettings.status (11) > show_current_game (3, a BoolValue) > value (1). false is an
// empty BoolValue; no field 3 at all means Discord's default (on).
const SHARING_ON = b64([0x5a, 4, 0x1a, 2, 0x08, 1]), SHARING_OFF = b64([0x5a, 2, 0x1a, 0]), NO_SHARING = b64([0x5a, 0]);
const ready = proto => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1" }, guilds: [], ...(proto === undefined ? {} : { user_settings_proto: proto }) } }));
const update = (proto, partial = false) => C.flux("USER_SETTINGS_PROTO_UPDATE", JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE", d: { settings: { type: 1, proto }, partial } }));

check("nothing known yet: on (Discord's default)", activitySharingEnabled(), true);
ready(SHARING_OFF);
await flush();
check("READY with the setting off: off, nothing fetched", [activitySharingEnabled(), gets.length], [false, 0]);
ready(NO_SHARING);
await flush();
check("READY's settings without it: Discord's default (on)", [activitySharingEnabled(), gets.length], [true, 0]);

remote = SHARING_OFF;
ready(undefined);
await flush();
check("READY without settings: fetched, and off from the answer", [gets.length, activitySharingEnabled()], [1, false]);
remote = SHARING_ON;
ready(undefined);
await flush();
check("again: on from the answer", [gets.length, activitySharingEnabled()], [2, true]);
remote = null;
ready(undefined);
await flush();
check("an answer without settings: the kept value stays", [gets.length, activitySharingEnabled()], [3, true]);

held = [];
remote = SHARING_ON;
ready(undefined);
update(SHARING_OFF);
for (const f of held) f();
held = null;
await flush();
check("an update while the fetch is out is newer: it wins", activitySharingEnabled(), false);

held = [];
remote = SHARING_ON;
ready(undefined);
update(b64([0x5a, 5, 0x0a, 3, 0x0a, 1, 0x78]), true);   // a partial update of another setting (the status)
for (const f of held) f();
held = null;
await flush();
check("a partial update of another setting during the fetch: the fetched value stays", activitySharingEnabled(), true);
held = [];
remote = SHARING_ON;
ready(undefined);
update(NO_SHARING);   // a full update without it: Discord's default, and newer
remote = SHARING_OFF;
for (const f of held) f();
held = null;
await flush();
check("a full update without it during the fetch: it wins (on)", activitySharingEnabled(), true);
update(SHARING_OFF);

update(SHARING_ON, true);
check("a partial update with it: on", activitySharingEnabled(), true);
update(b64([0x12, 0]), true);
check("a partial update without it: unchanged", activitySharingEnabled(), true);
check("kept in the plugin's settings for the next launch", settings.store.activitySharing, true);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
