// Node test: iLoveSpam clears the likely-spammer flag (1 << 20) on message authors in what Phoenix
// gets: new and edited messages, history and replied-to messages. Run: node runtime/test/ilovespam_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-ilovespam-"));
const entry = path.join(tmp, "entry.js");
const file = fs.readdirSync(path.join(R, "plugins/iLoveSpam")).find(f => f.startsWith("index."));
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/iLoveSpam", file))};\n`);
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
const SPAM = 1 << 20, OTHER = 1 << 6;
const gw = (type, d) => { const r = C.intercept(type, JSON.stringify({ op: 0, t: type, d })); return r && r !== "DROP" ? JSON.parse(r).d : d; };
const msg = (flags, ref) => ({ id: "5", channel_id: "c", content: "hi", author: { id: "8", public_flags: flags, flags }, ...(ref ? { referenced_message: ref } : {}) });

check("new message: flag cleared, others kept", gw("MESSAGE_CREATE", msg(SPAM | OTHER)).author, { id: "8", public_flags: OTHER, flags: OTHER });
check("new message without the flag: untouched", C.intercept("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: msg(OTHER) })) || "", "");
check("edited message", gw("MESSAGE_UPDATE", msg(SPAM)).author.public_flags, 0);
check("reply to a flagged author", gw("MESSAGE_CREATE", msg(0, msg(SPAM))).referenced_message.author.public_flags, 0);
const history = C.http("res:GET /channels/:id/messages", "/channels/c/messages", 200, JSON.stringify([msg(0), msg(SPAM | OTHER), msg(0, msg(SPAM))]));
check("history", JSON.parse(history).map(m => [m.author.public_flags, m.referenced_message?.author.public_flags]), [[0, null], [OTHER, null], [0, 0]]);
check("history without flags: untouched", C.http("res:GET /channels/:id/messages", "/channels/c/messages", 200, JSON.stringify([msg(0)])) || "", "");

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
