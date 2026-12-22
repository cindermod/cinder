// Node test: SecretRingToneEnabler. The work is native (plugins/secretRingTone/native.cpp changes
// Phoenix's pick of the call ring); this checks the plugin is Vencord's and that its start()/stop()
// set and undo that through the native helper, with the setting. The native side itself runs in
// test/secretringtone_native_test.cpp (sh test/secretringtone_native_test.sh).
// Run: node runtime/test/secretringtone_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const calls = [];
const stored = new Map();
const C = bootCinder({
    pluginEnabled: () => true, dataLoad: () => "{}", dataSave: () => {},
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
globalThis.VencordNative = { ...(globalThis.VencordNative ?? {}), pluginHelpers: { SecretRingToneEnabler: { setRing: (...a) => { calls.push(a); return true; } } } };
const [{ default: Plugin }] = await bundle(["plugins/secretRingTone/index.ts"]);
C.sync();

const def = Plugin.settings.def;
check("named as Vencord's", Plugin.name, "SecretRingToneEnabler");
check("Vencord's one setting, off by default", [Object.keys(def), def.onlySnow.default, def.onlySnow.restartNeeded], [["onlySnow"], false, true]);
check("Cinder's start of the enabled plugin sets the ring", calls.splice(0), [[true, false]]);
Plugin.stop();
Plugin.settings.store.onlySnow = true;
Plugin.start();
Plugin.stop();
check("stop() undoes it, start() sets it with onlySnow", calls, [[false, false], [true, true], [false, false]]);

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../plugins/secretRingTone");
const src = fs.readFileSync(path.join(dir, "index.ts"), "utf8");
ok("without the native side (not built there) start() and stop() do nothing", (src.match(/Native\?\.setRing\?\.\(/g) ?? []).length === 2);

const native = fs.readFileSync(path.join(dir, "native.cpp"), "utf8");
ok("the helper index.ts calls is the one native.cpp offers", /NativeHelper ring\{"SecretRingToneEnabler", "setRing", set_ring_helper, true\}/.test(native));
ok("native checks the plugin and its setting under their names", /kPlugin = "SecretRingToneEnabler"/.test(native) && /NativePatch reg\{"SecretRingToneEnabler"/.test(native) && /cinder_setting\(kPlugin, "onlySnow"\)/.test(native));
ok("the symbol native.cpp asks for is the patcher's", native.includes('cinder_symbol_opt("ringtone_secret_roll")'));

done();
