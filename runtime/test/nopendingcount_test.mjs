// Node test: NoPendingCount. The work is native (plugins/noPendingCount/native.cpp hooks Phoenix's
// badge counts); this checks the plugin's settings are Vencord's and that native.cpp reads the same
// keys and defaults. The native side itself (when it starts, its hooks, what the counts answer)
// runs in test/nopendingcount_native_test.cpp (sh test/nopendingcount_native_test.sh).
// Run: node runtime/test/nopendingcount_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const injected = [];
let enabled = true;
const C = bootCinder({ pluginEnabled: () => enabled, dataLoad: () => "{}", dataSave: () => {}, inject: f => { injected.push(JSON.parse(f)); return true; } });
const [{ default: Plugin }] = await bundle(["plugins/noPendingCount/index.ts"]);
C.sync();

const def = Plugin.settings.def;
const keys = ["hideFriendRequestsCount", "hideMessageRequestsCount", "hidePremiumOffersCount"];
check("named as Vencord's", Plugin.name, "NoPendingCount");
check("Vencord's three settings", Object.keys(def), keys);
check("all booleans, on by default", keys.map(k => [def[k].type, def[k].default]), keys.map(() => [3, true]));
check("defaults read through the store", keys.map(k => Plugin.settings.store[k]), [true, true, true]);
ok("the description says which counts stay", /Message Requests row and nitro offers keep their counts/.test(Plugin.description) && !/message requests, and nitro offers/.test(Plugin.description));
ok("the settings Cinder can't fully honour say so", /on Cinder/.test(def.hideMessageRequestsCount.description) && /^Not on Cinder yet/.test(def.hidePremiumOffersCount.unavailable));

const native = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../plugins/noPendingCount/native.cpp"), "utf8");
ok("native reads the two settings it uses, hidden when unset", /flag\("hideFriendRequestsCount"\)/.test(native) && /flag\("hideMessageRequestsCount"\)/.test(native) && /v\.is_boolean\(\) \? v\.get<bool>\(\) : true/.test(native));
ok("native checks the plugin under its name", /kPlugin = "NoPendingCount"/.test(native) && /NativePatch reg\{"NoPendingCount"/.test(native));
ok("off: Phoenix's own counts answer", /if \(!enabled\(\)\) return g_row_orig\(/.test(native) && /if \(!enabled\(\)\) return total;/.test(native));
ok("the symbols native.cpp asks for are the patcher's", ["pending_friends_row", "pending_home_total", "message_requests_count"].every(s => native.includes(`cinder_symbol_opt("${s}")`)));

// Phoenix draws its counts anew when the plugin goes on or off, by a harmless relationship event.
check("nothing is sent before you are logged in", injected.length, 0);
C.flux("READY", JSON.stringify({ t: "READY", d: { user: { id: "42", username: "me" }, guilds: [], relationships: [{ id: "7", type: 3 }] } }));
enabled = false;
C.sync();
enabled = true;
C.sync();
const again = { t: "RELATIONSHIP_REMOVE", op: 0, d: { id: "42", type: 0 } };
check("off and on: Phoenix counts again", injected, [again, again]);

done();
