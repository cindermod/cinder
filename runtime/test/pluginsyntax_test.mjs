// Node test: the harness compiles plugin code as tools/build_plugins.mjs does (tools/plugin_syntax.mjs):
// a plugin's async/await is lowered to .then, so the code after an await still runs as the plugin
// (js/cinder.js "owners"), while Cinder's own js/ modules keep native async, as they are embedded.
// Run: node runtime/test/pluginsyntax_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { R, bootCinder, bundle, check, done, ok, tempDir } from "./harness.mjs";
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

// A plugin's tsconfig.json is for its author's editor: types/ in its paths, "jsx": "preserve".
const apart = tempDir();
fs.writeFileSync(path.join(apart, "tsconfig.json"), '{ "compilerOptions": { "jsx": "react-jsx", "paths": { "@utils/*": ["./fake"] } } }');
fs.writeFileSync(path.join(apart, "fake.ts"), "export const sleep = 'fake';");
fs.writeFileSync(path.join(apart, "index.tsx"), 'import { sleep } from "@utils/misc"; export const x = <b>{sleep}</b>;');
const plain = (await build({ ...pluginBuildOptions(R, path.join(apart, "index.tsx"), path.join(apart, "out.js")), write: false })).outputFiles[0].text;
check("a plugin's own tsconfig.json changes nothing in the build", [/from "@utils\/misc"/.test(plain), plain.includes('__cinder.h("b"')], [true, true]);

// ---- the build: what Vencord's build gives a plugin besides its files
const dir = tempDir();
fs.writeFileSync(path.join(dir, "style.css"), "a { color: red }");
fs.writeFileSync(path.join(dir, "help.txt"), "help me");
fs.writeFileSync(path.join(dir, "index.ts"), `
    import "./style.css"; import style from "./style.css?managed"; import hash from "~git-hash"; import help from "file://help.txt?minify"; import help64 from "file://help.txt?base64"; import plugins from "~plugins";
    export default [style, hash, help, help64, plugins, IS_WEB, IS_DISCORD_DESKTOP];`);
const vencords = await build({ ...pluginBuildOptions(R, path.join(dir, "index.ts"), path.join(dir, "out.js")), write: false, logLevel: "silent" });
// ... and tools/build_plugins.mjs, in a folder of its own: such a plugin is unchanged the next time, until a file of it changes.
const own = tempDir(), plugin = path.join(own, "plugins", "alice");
fs.mkdirSync(path.join(own, "tools"), { recursive: true });
fs.mkdirSync(plugin, { recursive: true });
fs.cpSync(path.join(R, "js"), path.join(own, "js"), { recursive: true });
for (const f of ["build_plugins.mjs", "plugin_syntax.mjs", "package.json"]) fs.copyFileSync(path.join(R, "tools", f), path.join(own, "tools", f));
const esbuildHere = path.join(own, "tools/node_modules/esbuild");   // (esbuild itself stays where it is)
fs.mkdirSync(esbuildHere, { recursive: true });
fs.writeFileSync(path.join(esbuildHere, "index.js"), `module.exports = require(${JSON.stringify(path.join(R, "tools/node_modules/esbuild"))});`);
for (const f of ["style.css", "help.txt"]) fs.copyFileSync(path.join(dir, f), path.join(plugin, f));
fs.writeFileSync(path.join(plugin, "index.ts"), `import "./style.css"; import help from "file://help.txt"; import hash from "~git-hash"; import definePlugin from "@utils/types";
    export default definePlugin({ name: "Alice", description: help + hash });`);
const builds = () => spawnSync(process.execPath, [path.join(own, "tools", "build_plugins.mjs")], { encoding: "utf8" }).stdout.trim();
const first = builds(), second = builds();
fs.writeFileSync(path.join(plugin, "help.txt"), "other help");
check("... with stamps", [first, second, builds()], ["bundled 1 JS plugin(s)", "bundled 0 JS plugin(s), 1 unchanged", "bundled 1 JS plugin(s)"]);
ok("... its own definition is Cinder's", fs.readFileSync(path.join(own, "out/gen/plugins/alice/index.js"), "utf8").includes('from "@utils/types"'));
const text = vencords.outputFiles[0].text;
check("a .css import: built, with a warning for each file", [text.includes("color: red"), vencords.warnings.length, vencords.warnings.every(w => w.text.includes("Phoenix has no CSS"))], [false, 2, true]);
check("... and only its name is in the bundle", text.includes('"style.css"'), true);
ok("~git-hash, ~plugins, file:// and the IS_... names", ['from "cinder/version"', 'from "@api/PluginManager"', '"help me"', `"${btoa("help me")}"`, "false,", "true"].every(t => text.includes(t)), text);

check("a test's own plugin: Vencord's IS_... names too", (await bundle({ ts: "export default [IS_WEB, IS_DISCORD_DESKTOP];" })).default, [false, true]);

C.sync();
await new Promise(r => setImmediate(r));
check("a test's own plugin: still its owner after an await", [owners.before, owners.after], ["Awaits", "Awaits"]);

done();
