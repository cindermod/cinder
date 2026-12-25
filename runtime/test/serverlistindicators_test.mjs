// Node test: ServerListIndicators' part under the Home button. With both counts on, each has its own line: the server list
// is narrow, and side by side the second one was cut off. Run: node runtime/test/serverlistindicators_test.mjs (needs
// tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let now = 1000, mode = 1;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, uiSet: (slot, json) => slots.set(slot, json),
    settingGet: (p, k) => p === "ServerListIndicators" && k === "mode" ? String(mode) : undefined,
});
await bundle("plugins/serverListIndicators", { imports: BOOT_IMPORTS });
C.sync();

const texts = t => t.t === "text" ? t.s.trim() : { [t.dir]: t.c.map(texts) };
const drawn = async m => {
    mode = m;
    C.uiSchedule();
    for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); }
    return JSON.stringify(texts(JSON.parse(slots.get("serverlist-above"))));
};
check("servers and friends: a line for each", /"col":\["0 online","0 servers"\]/.test(await drawn(3)), true);
check("the friends only", /\["0 online"\]/.test(await drawn(2)), true);
check("the servers only", /\["0 servers"\]/.test(await drawn(1)), true);
done();
