// Node test: RelationshipNotifier. Removals you make yourself (seen as Phoenix's DELETE requests)
// are not reported; one made by the other side is. Each of yours is remembered by id, so two quick
// removals are both yours, and a request that failed does not hide a real removal much later.
// Run: node runtime/test/relationshipnotifier_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-relationshipnotifier-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/relationshipNotifier/index.ts"))};`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

let now = 1000;
const realNow = Date.now;
Date.now = () => now;
const stored = new Map();
const said = [];
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    notify: (title, body) => { said.push(body); return true; },
    toast: text => { said.push(text); return true; },
    appFocused: () => false,
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const users = [{ id: "2", username: "ann" }, { id: "3", username: "bob" }];
flux("READY", { user: { id: "1", username: "me" }, session_id: "s", users, relationships: users.map(u => ({ id: u.id, type: 1, user: u })), guilds: [] });
await flush();
const removeRequest = id => C.http("req:DELETE /users/@me/relationships/:id", `/users/@me/relationships/${id}`, "0", "");
const removed = async id => { said.length = 0; flux("RELATIONSHIP_REMOVE", { id, type: 1 }); await flush(); return said.filter(s => s.includes("removed you")); };

check("removed by them: reported", await removed("2"), ["ann removed you as a friend."]);
flux("RELATIONSHIP_ADD", { id: "2", type: 1, user: users[0] });

removeRequest("2");
removeRequest("3");
check("you remove two quickly: the first is yours", await removed("2"), []);
check("and the second", await removed("3"), []);
flux("RELATIONSHIP_ADD", { id: "2", type: 1, user: users[0] });

removeRequest("2");   // the request failed: no event comes
now += 10 * 60 * 1000;
check("a removal long after a request that failed: reported", await removed("2"), ["ann removed you as a friend."]);

Date.now = realNow;
process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
