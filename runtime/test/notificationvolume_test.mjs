// Node test: NotificationVolume. The work is native (plugins/notificationVolume/native.cpp scales
// the volume Phoenix's sound player is given); this checks the plugin's setting is Vencord's and
// that native.cpp reads the same key and default. The native side itself (when it starts, its
// hook, the volume it passes on) runs in test/notificationvolume_native_test.cpp
// (sh test/notificationvolume_native_test.sh).
// Run: node runtime/test/notificationvolume_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const C = bootCinder({ pluginEnabled: () => true, dataLoad: () => "{}", dataSave: () => {} });
const [{ default: Plugin }] = await bundle(["plugins/notificationVolume/index.ts"]);
C.sync();

const def = Plugin.settings.def;
check("named as Vencord's", Plugin.name, "NotificationVolume");
check("Vencord's one setting", Object.keys(def), ["notificationVolume"]);
const s = def.notificationVolume;
check("a slider from 0 to 100, 100 by default, not stuck to markers", [s.markers, s.default, s.stickToMarkers], [[0, 25, 50, 75, 100], 100, false]);
const described = JSON.parse(C.describe()).find(p => p.name === "NotificationVolume").options[0];
check("the desktop can enter a value between the markers", [described.markers, described.fineInput], [s.markers, true]);
ok("the slider says what it covers, what 100% is and that soundboard is separate", /call rings, join and leave/.test(s.description) && /100% is their normal level/.test(s.description) && /Soundboard sounds have their own/.test(s.description));
check("the default read through the store", Plugin.settings.store.notificationVolume, 100);

const native = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../plugins/notificationVolume/native.cpp"), "utf8");
ok("native reads notificationVolume, 100 when unset", /cinder_setting\(kPlugin, "notificationVolume"\)/.test(native) && /double pct = 100\.0;/.test(native) && /if \(v\.is_number\(\)\) pct = v\.get<double>\(\)/.test(native));
ok("native checks the plugin under its name", /kPlugin = "NotificationVolume"/.test(native) && /NativePatch reg\{"NotificationVolume"/.test(native));
ok("off: a factor of 1, which is Phoenix's own call", /if \(cinder_plugin_enabled\(kPlugin, false\)\) \{/.test(native) && /if \(f == 1\.0f\) return g_play_orig\(a1, a2, a3, volume, a5, a6, a7, a8\)/.test(native));
ok("the symbols native.cpp asks for are the patcher's, and only the two where a sound starts", JSON.stringify([...native.matchAll(/cinder_symbol_opt\("(\w+)"\)/g)].map(m => m[1]).sort()) === '["sound_play","sound_send"]');

done();
