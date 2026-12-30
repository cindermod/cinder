// Node test: CustomIdle (partial). The timeout itself is native (plugins/customIdle/native.cpp: the
// idle timer future gets the plugin's minutes before each poll; checked here by its source, the
// finder by patcher/tests/test_idle_timer.py). The settings only offer what works: other times than
// 0 where the native side found the timer. With the timeout at 0, Phoenix's automatic idle (status
// "idle" with afk/since) also goes out as online; a status the user picked is never changed; other
// timeouts leave the gateway alone.
// Run: node runtime/test/customidle_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let found = true, enabled = true;   // the native side's timerFound, and the plugin's switch
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled,
    nativeHelpers: plugin => plugin === "CustomIdle" && found !== undefined ? '["timerFound"]' : "[]",
    nativeCall: () => JSON.stringify(found),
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
check("timeout 0: online, then Phoenix goes idle by itself: sent as online (activities kept)", [identify("online"), op3("idle", AWAY, true)], ["same", ["online", 0, true, 1]]);
check("timeout 0: since alone marks it automatic too", op3("idle", AWAY, false), ["online", 0, false, 1]);
check("timeout 0: afk alone too; afk stays, so the phone still gets notifications", op3("idle", 0, true), ["online", 0, true, 1]);
check("coming back: online goes out unchanged", op3("online"), "same");
check("a picked idle is never changed", [op3("idle"), op3("idle", AWAY, true)], ["same", "same"]);
check("picked do not disturb: Phoenix's idle then is left alone", [op3("dnd"), op3("idle", AWAY, true)], ["same", "same"]);
check("picked invisible: left alone", [op3("invisible"), op3("idle", AWAY, true)], ["same", "same"]);
check("back to online: auto-idle rewritten again", [op3("online"), op3("idle", AWAY, true)], ["same", ["online", 0, true, 1]]);
check("IDENTIFY while away (reconnect): sent as online", identify("idle", AWAY, true), "online");
check("IDENTIFY with a picked idle: left", [identify("idle"), op3("idle", AWAY, true)], ["same", "same"]);
Plugin.settings.store.idleTimeout = 5;
check("another timeout: the gateway left alone (the native idle timer does it)", [op3("online"), op3("idle", AWAY, true)], ["same", "same"]);
for (const v of [-1, 0.001, 1e9, "0", null]) {
    Plugin.settings.store.idleTimeout = v;
    check(`timeout ${JSON.stringify(v)} isn't "never"`, [op3("online"), op3("idle", AWAY, true)], ["same", "same"]);
}
Plugin.settings.store.idleTimeout = 0;
enabled = false; C.sync();
check("switched off: Phoenix's idle goes out", [op3("online"), op3("idle", AWAY, true)], ["same", "same"]);
enabled = true; C.sync();
check("on again while an idle is picked: not taken for an automatic one, until a status was seen",
    [op3("idle", AWAY, true), op3("online"), op3("idle", AWAY, true)], ["same", "same", ["online", 0, true, 1]]);

// ---- the setting only offers what works ----
const option = async value => {
    found = value;
    // A plugin's helpers are asked for once, so a Cinder of its own for each.
    bootCinder({ now: () => 1000, pluginEnabled: () => true, settingGet: () => undefined,
        nativeHelpers: () => found === undefined ? "[]" : '["timerFound"]', nativeCall: () => JSON.stringify(found) });
    const { default: P } = await bundle("plugins/customIdle/index.ts");
    return { keys: Object.keys(P.settings.def), ...P.settings.def.idleTimeout, off: !P.enabledByDefault };
};
let o = await option(true);
check("one option, off by default, 10 minutes like Phoenix's own", [o.keys, o.off, o.default], [["idleTimeout"], true, 10]);
check("the timer was found: also a minute, up to an hour", [o.markers.slice(0, 6), o.markers.at(-1)], [[0, 1, 2, 3, 5, 10], 60]);
check("a working timer allows a time between markers", o.stickToMarkers, false);
check("the panel explains the shortest active timeout", o.description.includes("round up to one minute"), true);
check("and it says what a short time does to the phone", [/notifications on your phone/.test(o.description), /don't work/.test(o.description)], [true, false]);
for (const [name, value] of [["not found on this build", false], ["no native side (macOS)", undefined]]) {
    o = await option(value);
    check(`${name}: no custom time without the timer`, o.stickToMarkers, true);
    check(`${name}: only never and Phoenix's 10 minutes, and it says so`, [o.markers, /Other times don't work/.test(o.description), /phone/.test(o.description)], [[0, 10], true, false]);
}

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
check("a tiny timeout is a minute, not never", /if \(min > 0 && min < 1\) min = 1;/.test(native), true);
// Plugins and their options are registered before any native.cpp's start() runs (core/vpcore.cpp), so
// the answer must not wait for the hook.
const vpcore = fs.readFileSync(path.join(R, "core/vpcore.cpp"), "utf8");
check("the setting asks before the hook is there: the answer comes from the symbol map",
    [/NativeHelper found\{"CustomIdle", "timerFound", \[\][^\n]*idle_timer\(\)\.poll != nullptr/.test(native), /static const Found found = \[\] \{\s*Found f\{cinder_symbol_opt\("idle_timer_poll"\)/.test(native),
     vpcore.indexOf("early_hooks((HMODULE)self, exe);") < vpcore.indexOf("cinder_js_init(dir"), vpcore.indexOf("cinder_js_init(dir") < vpcore.indexOf("cinder_install_native_patches(")],
    [true, true, true, true]);

done();
