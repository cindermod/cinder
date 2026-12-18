// Creates a new built-in plugin with Vencord's layout, and a test for it:
//   node runtime/tools/new-plugin.mjs <Name> [--author <Name>]
// Name is the plugin's name as users see it, in Vencord's style (PascalCase: "ShowMeTheTime").
// Creates runtime/plugins/<name>/index.ts (folder in camelCase, like Vencord's) and
// runtime/test/<name>_test.mjs. The plugin works as made: an example setting and a message
// listener, with a test that passes. Change both from there.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const authorAt = args.indexOf("--author");
let author = authorAt !== -1 ? args.splice(authorAt, 2)[1] : null;
const name = args[0];

const fail = msg => { process.stderr.write(msg + "\n"); process.exit(1); };
if (!name || !/^[A-Z][A-Za-z0-9]*$/.test(name))
    fail("usage: node runtime/tools/new-plugin.mjs <Name> [--author <Name>]\n  Name in PascalCase, letters and digits, e.g. ShowMeTheTime");

// Devs.<Name> works for any name in Cinder (js/@utils/constants.js); default: your git user name.
if (!author) try { author = execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim(); } catch { }
author = (author ?? "").replace(/[^A-Za-z0-9_]/g, "");
if (!/^[A-Za-z_]/.test(author)) author = "YourName";

const folder = name[0].toLowerCase() + name.slice(1);
const pluginDir = path.join(runtime, "plugins", folder);
const testFile = path.join(runtime, "test", `${folder}_test.mjs`);
if (fs.existsSync(pluginDir)) fail(`runtime/plugins/${folder} already exists`);
if (fs.existsSync(testFile)) fail(`runtime/test/${folder}_test.mjs already exists`);

const plugin = `/*
 * ${name}: TODO, what it does in a line or two (and, for a port, where from and what differs).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    signature: {
        type: OptionType.STRING,
        description: "Text added to the end of every message you send (empty: nothing)",
        default: "",
    },
});

export default definePlugin({
    name: "${name}",
    description: "TODO: what it does, in one sentence",
    authors: [Devs.${author}],
    tags: [],
    settings,

    // Runs on every message you send (Vencord's MessageEvents); change msg.content to change it.
    onBeforeMessageSend(_channelId, msg) {
        if (settings.store.signature) msg.content += " " + settings.store.signature;
    },

    start() { },
    stop() { },
});
`;

const test = `// Node test: ${name} through the real cinder.js, with the native side faked. Run:
// node runtime/test/${folder}_test.mjs, or all tests: node runtime/test/run_all.mjs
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-${folder}-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    ...["cinder/collate", "cinder/url", "cinder/stores", "cinder/ui", "@api/MessageEvents", "@api/MessageAccessories", "@api/ChatButtons"].map(m => \`import "\${m}";\`),
    \`export { default as Plugin } from \${JSON.stringify(path.join(R, "plugins/${folder}/index.ts"))};\`,
].join("\\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

// The native side: settings in a Map, everything else does nothing. Add what the plugin uses
// (toast, rest, notify, dataLoad/dataSave, now: see the other tests in this folder).
const stored = new Map();
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(\`\${p}.\${k}\`), settingSet: (p, k, v) => stored.set(\`\${p}.\${k}\`, v),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin } = await import(pathToFileURL(bundle).href);
C.sync();   // starts enabled plugins

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : \`\\n    want \${JSON.stringify(want)}\\n    got  \${JSON.stringify(got)}\`) + "\\n");
};

// Sending a message as Phoenix does: the REST body goes through the plugins' hooks.
const send = content => {
    const r = C.http("req:POST /channels/:id/messages", "/channels/123/messages", 0, JSON.stringify({ content }));
    return r ? JSON.parse(r).content : content;
};

check("no signature: unchanged", send("hello"), "hello");
Plugin.settings.store.signature = "~ sent with Cinder";
check("signature: added at the end", send("hello"), "hello ~ sent with Cinder");

process.stdout.write(\`\\n\${n - bad}/\${n} passed\\n\`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
`;

fs.mkdirSync(pluginDir);
fs.writeFileSync(path.join(pluginDir, "index.ts"), plugin);
fs.writeFileSync(testFile, test);
process.stdout.write(`created runtime/plugins/${folder}/index.ts and runtime/test/${folder}_test.mjs
next:
  node runtime/test/${folder}_test.mjs      run its test
  node runtime/tools/build_plugins.mjs      bundle the plugins (runtime/build.sh or build.cmd builds Cinder with them)
see docs/writing-plugins.md
`);
