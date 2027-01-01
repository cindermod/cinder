// Node test: the harness compiles plugin code as tools/build_plugins.mjs does (tools/plugin_syntax.mjs):
// a plugin's async/await is lowered to .then, so the code after an await still runs as the plugin
// (js/cinder.js "owners"), while Cinder's own js/ modules keep native async, as they are embedded.
// Run: node runtime/test/pluginsyntax_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { R, bootCinder, bundle, check, done, tempDir } from "./harness.mjs";
import { pluginBuildOptions } from "../tools/plugin_syntax.mjs";

const C = bootCinder({ now: () => 1000, pluginEnabled: () => true });
const [{ firstMessageId }, { popNotice }, { owners }] = await bundle([
    "plugins/jumpToTop/index.tsx", "@api/Notices",
    { ts: `import definePlugin from "@utils/types";
export const owners: Record<string, string | null> = {};
export default definePlugin({
    name: "Awaits",
    async start() {
        owners.before = globalThis.__cinder.currentOwner();
        await null;
        owners.after = globalThis.__cinder.currentOwner();
    },
});` },
]);

const native = f => /^async\b/.test(f.toString()) || /\bawait\b/.test(f.toString());
check("a plugin file's async function: lowered (no native async/await)", native(firstMessageId), false);
check("a js/ module's async function: kept native", native(popNotice), true);

// A test's esbuild plugin that changes a plugin file (as menus_test does): what it gives is lowered too.
const tweak = { name: "tweak", setup(b) {
    b.onLoad({ filter: /pinDms[\\/]constants\.ts$/ }, a => ({ contents: `${fs.readFileSync(a.path, "utf8")}\nexport const extra = async () => { await null; };\n`, loader: "ts" }));
} };
const { extra } = await bundle("plugins/pinDms/constants.ts", { plugins: [tweak] });
check("a plugin file a test's own onLoad gave: lowered too", native(extra), false);

// A module a plugin bundles from outside plugins/ and js/ (where npm libraries come from): production
// bundles it into the plugin, lowered with it, so the harness lowers it too.
const lib = path.join(tempDir(), "lib.js");
fs.writeFileSync(lib, "export const fromLib = async () => { await null; };\n");
const { fromLib } = await bundle({ ts: `export { fromLib } from ${JSON.stringify(lib)};` });
check("a library a plugin bundles (outside plugins/ and js/): lowered too", native(fromLib), false);

// Cinder's build itself (tools/build_plugins.mjs bundles each plugin with pluginBuildOptions): a
// plugin's bundle has no native async/await left, and Cinder's js/ modules stay imports.
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");
// jumpToTop's own source has async functions and awaits.
const prod = pluginBuildOptions(R, path.join(R, "plugins/jumpToTop/index.tsx"), path.join(tempDir(), "index.js"));
const nativeAsync = code => [/\basync\s+(function|\(|[\w$]+\s*=>)/.test(code), /\bawait\b/.test(code)];
const code = (await build({ ...prod, write: false, logLevel: "error" })).outputFiles[0].text;
check("Cinder's build: the plugin bundle has no native async/await", nativeAsync(code), [false, false]);
const unlowered = (await build({ ...prod, supported: {}, write: false, logLevel: "error" })).outputFiles[0].text;
check("Cinder's build without the lowering: native async/await found (the check above can fail)", nativeAsync(unlowered), [true, true]);
check("Cinder's build: js/ modules stay imports", /from\s*"@api\//.test(code) || /from\s*"@webpack/.test(code) || /from\s*"cinder\//.test(code), true);

// A library: the file beside the plugin's index file goes first, then what is installed from npm.
const own = tempDir();
fs.writeFileSync(path.join(own, "index.ts"), 'import { GIFEncoder } from "gifenc"; console.log(GIFEncoder);');
const withLib = async () => (await build({ ...pluginBuildOptions(R, path.join(own, "index.ts"), path.join(own, "out.js")), write: false, logLevel: "error" })).outputFiles[0].text;
check("Cinder's build: a library that Cinder has for everybody stays an import", /from\s*"gifenc"/.test(await withLib()), true);
fs.writeFileSync(path.join(own, "index.ts"), 'import { transform } from "sucrase"; console.log(transform);');
check("Cinder's build: any other one from npm is put in", /from\s*"sucrase"/.test(await withLib()), false);
fs.writeFileSync(path.join(own, "index.ts"), 'import { GIFEncoder } from "gifenc"; console.log(GIFEncoder);');
fs.writeFileSync(path.join(own, "gifenc.js"), 'export const GIFEncoder = "beside the plugin";');
check("Cinder's build: a library's file beside the plugin goes first", (await withLib()).includes("beside the plugin"), true);

// The entry can destructure a native.ts helper before its definePlugin call.
fs.writeFileSync(path.join(own, "native.ts"), 'export function read(_event: unknown) { return 7; }');
fs.writeFileSync(path.join(own, "index.ts"), `
const definePlugin = __cinder.definePlugin;
const { read } = VencordNative.pluginHelpers.Early;
globalThis.earlyResult = read();
export default definePlugin({ name: "Early", authors: [], description: "" });
`);
const side = path.join(own, "early.mjs");
fs.writeFileSync(side, await withLib());
await import(pathToFileURL(side).href);
check("a built-in helper works before the plugin is defined", await globalThis.earlyResult, 7);
delete globalThis.earlyResult;
const held = globalThis.VencordNative.pluginHelpers.Early.read;
let failed = false;
try { C.ourNative("Early", { read: () => 10 }, () => { throw new Error("failed load"); }); }
catch { failed = true; }
check("a failed entry restores the previous helper", [failed, await held()], [true, 7]);

C.sync();
await new Promise(r => setImmediate(r));
check("a test's own plugin: still its owner after an await", [owners.before, owners.after], ["Awaits", "Awaits"]);

done();
