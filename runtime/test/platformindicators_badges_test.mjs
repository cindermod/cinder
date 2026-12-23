// Node test: PlatformIndicators' profile badges. Each platform a user is on becomes a badge in the
// profile response Phoenix draws (an emoji image on Discord's CDN in the status's colour, the
// platform's name as its tooltip), at the start as Vencord's; your own come from your sessions; a
// platform or status without an emoji id, bots and the "badges" setting off add none; and they are
// not listed in "Your badges".
// Run: node runtime/test/platformindicators_badges_test.mjs (needs npm install in runtime/tools).
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./quickjs_env.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-platformbadges-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin, BADGE_EMOJI } from ${JSON.stringify(path.join(R, "plugins/platformIndicators/index.tsx"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, BADGE_EMOJI } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    users: [{ id: "2", username: "alice" }, { id: "3", username: "robot", bot: true }, { id: "4", username: "bob" }],
    sessions: [
        { session_id: "a", status: "idle", client_info: { client: "desktop", os: "windows" } },
        { session_id: "b", status: "online", client_info: { client: "mobile", os: "android" } },
    ],
} }));
const presence = (id, client_status) => C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { user: { id }, status: "online", client_status } }));
presence("2", { desktop: "dnd", web: "online" });
presence("3", { desktop: "online" });
presence("4", { vr: "idle" });

const profile = (id, badges = [{ id: "hypesquad", description: "HypeSquad", icon: "abc" }]) => {
    const r = C.http("res:GET /users/:id/profile", `/users/${id}/profile`, 200, JSON.stringify({ user: { id }, badges }));
    return r ? JSON.parse(r).badges : badges;
};

C.sync();
const shipped = { ...BADGE_EMOJI };
check("every platform and status has an emoji id", Object.entries(shipped).filter(([, id]) => !/^\d{17,20}$/.test(id)).map(([k]) => k), []);
check("20 emoji ids, all different", new Set(Object.values(shipped)).size, 20);
for (const k of Object.keys(BADGE_EMOJI)) BADGE_EMOJI[k] = "";
check("no emoji ids: no badges", profile("2").length, 1);

Object.assign(BADGE_EMOJI, { desktop_dnd: "111", web_online: "222", desktop_idle: "333", mobile_online: "444" });
const b = profile("2");
check("one badge per platform, at the start", b.map(x => x.id), ["vc-platform-indicator-desktop", "vc-platform-indicator-web", "hypesquad"]);
check("tooltip is the platform", b.slice(0, 2).map(x => x.description), ["Desktop", "Web"]);
check("icon is the status's emoji on the CDN", b.slice(0, 2).map(x => x.icon), ["../emojis/111", "../emojis/222"]);
check("your own from your sessions", profile("1").map(x => x.id), ["vc-platform-indicator-desktop", "vc-platform-indicator-mobile", "hypesquad"]);
check("your own colours by session status", profile("1").slice(0, 2).map(x => x.icon), ["../emojis/333", "../emojis/444"]);
check("bots: none", profile("3").length, 1);
check("no emoji for that platform and status: none", profile("4").length, 1);

const dir = C.http("res:GET /users/@me/badges", "/users/@me/badges", 200, JSON.stringify({ badges: [] }));
check("not in \"Your badges\"", dir ? JSON.parse(dir).badges.length : 0, 0);

Plugin.stop();
check("stopped: none", profile("2").length, 1);
stored.set("PlatformIndicators.badges", false);
Plugin.start();
check("badges setting off: none", profile("2").length, 1);
Plugin.stop();

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
