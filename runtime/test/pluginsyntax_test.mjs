// Node test: the harness compiles plugin code as tools/build_plugins.mjs does (tools/plugin_syntax.mjs):
// a plugin's async/await is lowered to .then, so the code after an await still runs as the plugin
// (js/cinder.js "owners"), while Cinder's own js/ modules keep native async, as they are embedded.
// Run: node runtime/test/pluginsyntax_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { bootCinder, bundle, check, done, tempDir } from "./harness.mjs";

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

C.sync();
await new Promise(r => setImmediate(r));
check("a test's own plugin: still its owner after an await", [owners.before, owners.after], ["Awaits", "Awaits"]);

done();
