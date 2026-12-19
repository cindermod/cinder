// Node test: CustomIdle (partial). The timeout itself is native (plugins/customIdle/native.cpp: the
// idle timer future gets the plugin's minutes before each poll; checked here by its source, the
// finder by patcher/tests/test_idle_timer.py). With the timeout at 0, Phoenix's
// automatic idle (status "idle" with afk/since) also goes out as online; a status the user picked
// is never changed; other timeouts leave the gateway alone.
// Run: node runtime/test/customidle_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin } = await bundle("plugins/customIdle/index.ts");
C.sync();

const activities = [{ type: 0, name: "Game" }];
// What goes out for an op 3 Phoenix sends: [status, since, afk], or "same" when unchanged.
const op3 = (status, since = 0, afk = false) => {
    const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since, activities, afk } }));
    if (!r) return "same";
    const d = JSON.parse(r).d;
    return [d.status, d.since, d.afk, d.activities.length];
};
const identify = (status, since = 0, afk = false) => {
    const r = C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status, since, activities, afk } } }));
    return r ? JSON.parse(r).d.presence.status : "same";
};
const AWAY = 1765000000000;

check("default timeout (10): Phoenix's idle left alone", [identify("online"), op3("idle", AWAY, true)], ["same", "same"]);
Plugin.settings.store.idleTimeout = 0;
check("timeout 0: online, then Phoenix goes idle by itself: sent as online (activities kept)", [identify("online"), op3("idle", AWAY, true)], ["same", ["online", 0, false, 1]]);
check("timeout 0: since alone marks it automatic too", op3("idle", AWAY, false), ["online", 0, false, 1]);
check("timeout 0: afk alone too", op3("idle", 0, true), ["online", 0, false, 1]);
check("coming back: online goes out unchanged", op3("online"), "same");
check("a picked idle is never changed", [op3("idle"), op3("idle", AWAY, true)], ["same", "same"]);
check("picked do not disturb: Phoenix's idle then is left alone", [op3("dnd"), op3("idle", AWAY, true)], ["same", "same"]);
check("picked invisible: left alone", [op3("invisible"), op3("idle", AWAY, true)], ["same", "same"]);
check("back to online: auto-idle rewritten again", [op3("online"), op3("idle", AWAY, true)], ["same", ["online", 0, false, 1]]);
check("IDENTIFY while away (reconnect): sent as online", identify("idle", AWAY, true), "online");
check("IDENTIFY with a picked idle: left", [identify("idle"), op3("idle", AWAY, true)], ["same", "same"]);
Plugin.settings.store.idleTimeout = 5;
check("another timeout: the gateway left alone (the native idle timer does it)", [op3("online"), op3("idle", AWAY, true)], ["same", "same"]);
check("getIdleTimeout as Vencord's", [Plugin.getIdleTimeout(), (Plugin.settings.store.idleTimeout = 0, Plugin.getIdleTimeout())], [300000, null]);

const native = fs.readFileSync(path.join(R, "plugins/customIdle/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"CustomIdle", start, true\}/.test(native), /cinder_plugin_enabled\("CustomIdle", false\)/.test(native)],
    [true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
const patcher = fs.readFileSync(path.join(R, "../patcher/phxpatch.py"), "utf8");
check("idle_timer_poll: looked up by the plugin and declared for the patcher",
    [native.includes('cinder_symbol_opt("idle_timer_poll")'), decls.includes('("idle_timer_poll", "w", "")')], [true, true]);
check("idle_timer_ms: read by the plugin (off when absent) and derived by the patcher",
    [native.includes('cinder_field_opt("idle_timer_ms", kNoField)'), /"idle_timer_ms": lambda img: _idle_timer\(img\)\["off"\]/.test(patcher)], [true, true]);
// The idle timer's own timeout is changed before each poll; threshold() (the AFK side) is not hooked.
check("writes the timeout field before the original poll", /\*field = v;[\s\S]*return g_poll\(self, cx\);/.test(native), true);
check("leaves threshold() alone", /idle_threshold|_ReturnAddress/.test(native), false);
check("off again: each timer gets Phoenix's value back, kept per timer",
    [/if \(e\.self == self\) t = &e;/.test(native), /else if \(t && cur != t->written\)[\s\S]*t->orig = cur;/.test(native),
     /if \(t->written && cur == t->written && t->orig\) \*field = t->orig;/.test(native), /g_orig|g_written/.test(native)],
    [true, true, true, false]);
check("reads idleTimeout in minutes, Vencord's default 10", /cinder_setting\("CustomIdle", "idleTimeout"\)[\s\S]*: 10\.0;[\s\S]*min \* 60000\.0/.test(native), true);
check("0 never goes idle, without wrapping (2^40 ms)", [/kNever = 1ull << 40;/.test(native), /ms \? \(uint64_t\)ms : kNever/.test(native)], [true, true]);
check("a tiny timeout is a second, not never", /if \(min > 0 && ms < 1000\) ms = 1000;/.test(native), true);

done();
