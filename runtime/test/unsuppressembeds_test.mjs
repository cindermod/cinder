// Node test: UnsuppressEmbeds' message menu item through the real cinder.js and stores: shown where
// Vencord shows it (next to Discord's Delete Message: your own messages, or Manage Messages in a
// server; not your own without Embed Links). Run: node runtime/test/unsuppressembeds_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-unsuppressembeds-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/unsuppressEmbeds/index.tsx"))};\n`);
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
await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

// Me ("1"). g1: @everyone can view, send and embed in c1, not embed in c1n. g2: a role with Manage
// Messages (c2). dm: a DM with "8".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [
        { id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11, 14]) }],
            channels: [{ id: "c1", type: 0 }, { id: "c1n", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([14]) }] }] },
        { id: "g2", owner_id: "9", roles: [{ id: "g2", permissions: P([10, 11, 14]) }, { id: "mod", permissions: P([13]) }],
            channels: [{ id: "c2", type: 0 }] },
    ],
    merged_members: [[{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["mod"] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
} }));

const item = (channel_id, author, m = {}) => {
    const r = C.messageMenu("UnsuppressEmbeds", JSON.stringify({ id: "50", channel_id, author: { id: author }, content: "x", embeds: [{ type: "link" }], flags: 0, ...m }));
    return JSON.parse(r ?? "null")?.add?.map(i => i.label) ?? [];
};
check("own message, server", item("c1", "1"), ["Suppress Embeds"]);
check("own message, suppressed", item("c1", "1", { embeds: [], flags: 4 }), ["Unsuppress Embeds"]);
check("own message, no Embed Links", item("c1n", "1"), []);
check("someone else's, no Manage Messages", item("c1", "8"), []);
check("someone else's, Manage Messages", item("c2", "8"), ["Suppress Embeds"]);
check("own message, DM", item("dm", "1"), ["Suppress Embeds"]);
check("someone else's, DM", item("dm", "8"), []);
check("no embeds, not suppressed", item("c1", "1", { embeds: [] }), []);
check("unknown channel: shown as before", item("c404", "8"), ["Suppress Embeds"]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
