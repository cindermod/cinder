// Node test: DisableCallIdle. The work is native (plugins/disableCallIdle/native.cpp makes Phoenix's
// call idle check take the "camp in DM" answer); this checks the plugin is Vencord's and that its
// start()/stop() set and undo that through the native helper. The native side itself runs in
// test/disablecallidle_native_test.cpp (sh test/disablecallidle_native_test.sh).
// Run: node runtime/test/disablecallidle_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const calls = [];
const C = bootCinder({ pluginEnabled: () => true, dataLoad: () => "{}", dataSave: () => {} });
globalThis.VencordNative = { ...(globalThis.VencordNative ?? {}), pluginHelpers: { DisableCallIdle: { setCamp: on => { calls.push(on); return true; } } } };
const [{ default: Plugin }] = await bundle(["plugins/disableCallIdle/index.ts"]);
C.sync();

check("named as Vencord's", Plugin.name, "DisableCallIdle");
check("no settings, as Vencord's", Plugin.settings, undefined);
ok("the description says only what Cinder does: no AFK channel move yet", /kicked from a DM voice call/.test(Plugin.description) && !/AFK/i.test(Plugin.description));
check("Cinder's start of the enabled plugin sets the check", calls, [true]);
Plugin.stop();
Plugin.start();
check("stop() undoes it, start() sets it again", calls, [true, false, true]);

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../plugins/disableCallIdle/index.ts"), "utf8");
ok("without the native side (not built there) start() and stop() do nothing", (src.match(/Native\?\.setCamp\?\.\(/g) ?? []).length === 2);

const native = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../plugins/disableCallIdle/native.cpp"), "utf8");
ok("the helper index.ts calls is the one native.cpp offers", /NativeHelper camp\{"DisableCallIdle", "setCamp", set_camp_helper, true\}/.test(native));
ok("native checks the plugin under its name", /kPlugin = "DisableCallIdle"/.test(native) && /NativePatch reg\{"DisableCallIdle"/.test(native));
ok("the symbol native.cpp asks for is the patcher's", native.includes('cinder_symbol_opt("voice_call_idle_check")'));

done();
