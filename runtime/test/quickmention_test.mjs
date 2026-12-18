// Node test: QuickMention's message menu item through the real cinder.js and stores. "Quick Mention"
// puts "<@author> " in the message box (or copies it where the box can't be written), and is left
// out where Vencord hides its button: a server channel you can't send in.
// Run: node runtime/test/quickmention_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-quickmention-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/quickMention/index.tsx"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
const appended = [], copied = [], toasts = [];
let canAppend = true;
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    appendDraftText: t => canAppend && appended.push(t) > 0,
    copy: t => { copied.push(t); return true; },
    toast: t => { toasts.push(t); return true; },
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

// Me ("1"). g1: @everyone can view and send in c1, not send in c1ro. g2: a role that can send in
// c2ro despite the channel's deny. dm: a DM with "8".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [
        { id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11]) }],
            channels: [{ id: "c1", type: 0 }, { id: "c1ro", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([11]) }] }] },
        { id: "g2", owner_id: "9", roles: [{ id: "g2", permissions: P([10, 11]) }, { id: "talk", permissions: "0" }],
            channels: [{ id: "c2ro", type: 0, permission_overwrites: [{ id: "g2", type: 0, allow: "0", deny: P([11]) }, { id: "talk", type: 0, allow: P([11]), deny: "0" }] }] },
    ],
    merged_members: [[{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["talk"] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
} }));

const menu = (channel_id, author, m = {}) =>
    (JSON.parse(C.messageMenu("QuickMention", JSON.stringify({ id: "50", channel_id, author: author && { id: author }, content: "hi", ...m })) ?? "null")?.add ?? [])
        .filter(i => i.label === "Quick Mention");
const labels = (...a) => menu(...a).map(i => i.label);

check("someone's message in a server channel", labels("c1", "8"), ["Quick Mention"]);
check("own message too (as Vencord)", labels("c1", "1"), ["Quick Mention"]);
check("server channel you can't send in: left out", labels("c1ro", "8"), []);
check("send allowed by a role overwrite: shown", labels("c2ro", "8"), ["Quick Mention"]);
check("DM", labels("dm", "8"), ["Quick Mention"]);
check("unknown channel: shown", labels("c404", "8"), ["Quick Mention"]);
check("no author: left out", labels("c1", null), []);
check("icon", menu("c1", "8")[0]?.icon, "At");

C.menuAction("QuickMention", menu("c1", "8")[0].id);
check("click puts the mention and a space in the message box", appended, ["<@8> "]);
canAppend = false;
C.menuAction("QuickMention", menu("dm", "42")[0].id);
check("no message box to write: copied, with a toast", [appended.length, copied, toasts.length], [1, ["<@42> "], 1]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
