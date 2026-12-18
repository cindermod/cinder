// Node test: TypingTweaks' "A, B, and N others are typing..." text, through the real cinder.js and
// stores: as Vencord, blocked and ignored users are left out. Run: node runtime/test/typingtweaks_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-typingtweaks-"));
const entry = path.join(tmp, "entry.js");
const file = fs.readdirSync(path.join(R, "plugins/typingTweaks")).find(f => f.startsWith("index."));
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/typingTweaks", file))};\n`);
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
const { Plugin } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const gateway = (type, d) => {
    const frame = JSON.stringify({ op: 0, t: type, d });
    const r = C.intercept(type, frame);
    C.flux(type, r && r !== "DROP" ? r : frame);
};

// Me ("1") in g1/c1 with six others: 7 blocked, 8 ignored.
const users = ["2", "3", "4", "5", "6", "7", "8"].map(id => ({ id, username: "u" + id }));
gateway("READY", {
    user: { id: "1", username: "me" }, users,
    guilds: [{ id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: "3072" }], channels: [{ id: "c1", type: 0 }] }],
    merged_members: [[{ user_id: "1", roles: [] }]],
    relationships: [{ id: "7", type: 2 }, { id: "8", type: 1, user_ignored: true }],
});
C.setSelected("c1", "g1");
const typing = id => gateway("TYPING_START", { channel_id: "c1", guild_id: "g1", user_id: id, timestamp: 1 });

for (const id of ["2", "3", "4"]) typing(id);
check("three typing: Phoenix's own text", Plugin.typingSeveralText(), "");
typing("7"); typing("8");
check("blocked and ignored don't count", Plugin.typingSeveralText(), "");
typing("5");
check("four (not counting blocked/ignored)", Plugin.typingSeveralText(), "u2, u3, and 2 others are typing...");

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
