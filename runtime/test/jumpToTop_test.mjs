// Node test: JumpToTop through the real cinder.js, with the native side faked. Run:
// node runtime/test/jumpToTop_test.mjs, or all tests: node runtime/test/run_all.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

// The plugin bundled with Cinder's own js/ modules ("@webpack/common", "@api/...", ...), after the
// modules Cinder loads at startup (core/js.cpp's boot list): they wire up plugin fields such as
// onBeforeMessageSend.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-jumpToTop-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    ...["cinder/collate", "cinder/url", "cinder/stores", "cinder/ui", "@api/MessageEvents", "@api/MessageAccessories", "@api/ChatButtons"].map(m => `import "${m}";`),
    `export * from ${JSON.stringify(path.join(R, "plugins/jumpToTop/index.tsx"))};`,
    `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/jumpToTop/index.tsx"))};`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

// The native side: settings in a Map, REST answered from `rest` (url -> [status, body]), and the
// links __native.navigate was asked to open.
const stored = new Map();
const rest = new Map(), navigated = [], restUrls = [];
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        restUrls.push(`${method} ${url}`);
        const [st, body] = rest.get(url) ?? [404, "{}"];
        queueMicrotask(() => globalThis.__cinderRestDone(id, st, body, st >= 400 ? "http " + st : ""));
        return true;
    },
    navigate: path => { navigated.push(path); return true; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const M = await import(pathToFileURL(bundle).href);
C.sync();   // starts enabled plugins

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [{ id: "100", owner_id: "1", roles: [{ id: "100", permissions: "3072" }], channels: [
        { id: "200", type: 0 }, { id: "300", type: 15 }, { id: "301", type: 11, parent_id: "300" }, { id: "201", type: 11, parent_id: "200" },
    ] }],
    private_channels: [{ id: "500", type: 1, recipient_ids: ["8"] }],
} }));

rest.set("/channels/200/messages?after=0&limit=1", [200, JSON.stringify([{ id: "777", channel_id: "200" }])]);
await M.jumpToTop("200");
check("asks Discord for the channel's first message", restUrls.at(-1), "GET /channels/200/messages?after=0&limit=1");
check("server channel: opens it at that message", navigated.at(-1), "/channels/100/200/777");

rest.set("/channels/500/messages?after=0&limit=1", [200, JSON.stringify([{ id: "901" }])]);
await M.jumpToTop("500");
check("DM: under @me", navigated.at(-1), "/channels/@me/500/901");

await M.jumpToTop("201");
check("lookup fails: the channel's own id, as Vencord jumps", navigated.at(-1), "/channels/100/201/201");

rest.set("/channels/200/messages?after=0&limit=1", [200, "[]"]);
await M.jumpToTop("200");
check("empty channel: the channel's own id", navigated.at(-1), "/channels/100/200/200");

rest.set("/channels/200/messages?after=0&limit=1", [200, JSON.stringify([{ id: "../x" }])]);
await M.jumpToTop("200");
check("an odd id from the response is not used", navigated.at(-1), "/channels/100/200/200");

check("forum post: is one", !!C.channelById("301")?.isForumPost(), true);
check("thread in a text channel: not a forum post", !!C.channelById("201")?.isForumPost(), false);
check("text channel: not a forum post", !!C.channelById("200")?.isForumPost(), false);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
