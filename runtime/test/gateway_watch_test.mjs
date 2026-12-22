// Node test: which gateway types the native side is told a handler may rewrite. Phoenix's gateway
// thread waits for the JS lock up to the rewrite's run budget for those, briefly for types the core's
// stores only watch (core/js_lock.h js_gateway_wait_ms). The stores' typing interceptors watch;
// a plugin's addGatewayInterceptor may rewrite. Run: node runtime/test/gateway_watch_test.mjs
// (needs npm install in runtime/tools).
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-gateway-watch-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { TypingStore } from "@webpack/common";\nexport { addGatewayInterceptor } from "@api/Gateway";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const wants = [];   // [type, watch] per gatewayWant call
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    gatewayWant: (type, watch) => { wants.push([type, watch === true]); },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { TypingStore, addGatewayInterceptor } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const asked = type => wants.filter(([t]) => t === type).map(([, w]) => w ? "watch" : "rewrite");

const listener = () => { };
TypingStore.addChangeListener(listener);
check("the stores' TYPING_START handler only watches", asked("TYPING_START"), ["watch"]);
check("the stores' MESSAGE_CREATE handler only watches", asked("MESSAGE_CREATE"), ["watch"]);

// A watcher cannot change the frame: what its handler returns is ignored.
const frame = JSON.stringify({ op: 0, t: "TYPING_START", d: { channel_id: "c1", user_id: "2", timestamp: 1 } });
check("a watched frame stays as it is", C.intercept("TYPING_START", frame), "");

// A plugin's interceptor on the same type may rewrite it: native is told so.
addGatewayInterceptor("MESSAGE_CREATE", d => ({ ...d, content: "x" }));
check("a plugin interceptor asks for MESSAGE_CREATE as a rewrite", asked("MESSAGE_CREATE"), ["watch", "rewrite"]);
const msg = JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "1", channel_id: "c1", author: { id: "2" }, content: "a" } });
check("and its rewrite still applies", JSON.parse(C.intercept("MESSAGE_CREATE", msg)).d.content, "x");

TypingStore.removeChangeListener(listener);
process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
