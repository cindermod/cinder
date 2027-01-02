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
const notices = [], cleared = [];
const settle = async () => { for (let i = 0; i < 3; i++) { C.tick(); await new Promise(r => setImmediate(r)); } };
let wentOnline = 0;
let found = true, enabled = true;   // the native side's timerFound, and the plugin's switch
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled,
    nativeHelpers: plugin => plugin === "CustomIdle" && found !== undefined ? '["timerFound","canRemain","goOnline"]' : "[]",
    nativeCall: (_p, name) => { if (name === "goOnline") wentOnline++; return JSON.stringify(found); },
    noticeShow: (id, text, button) => { notices.push({ id, text, button }); return true; },
    noticeClear: id => { cleared.push(id); },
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

Plugin.settings.store.remainInIdle = false;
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

// ---- remain in idle ----
Plugin.settings.store.idleTimeout = 10;
Plugin.settings.store.remainInIdle = true;
const press = async what => { C.noticeEvent(notices.at(-1).id, what); await settle(); };
check("online, then away: goes out as it is", [op3("online"), op3("idle", AWAY, true)], ["same", "same"]);
check("back: still idle to others, since then, and no phone notifications", op3("online"), ["idle", AWAY, false, 1]);
await settle();
check("one notice with a button", [notices.length, notices.at(-1)?.button], [1, "Go online"]);
check("another update meanwhile (a game): still idle", op3("online"), ["idle", AWAY, false, 1]);
check("a reconnect meanwhile too", identify("online"), "idle");
await settle();
check("and no second notice", notices.length, 1);
await press("button");
check("the button asks Phoenix to send it again, and the notice goes", [wentOnline, cleared.includes(notices[0].id)], [1, true]);
check("which goes out as online at once, and so does what follows", [op3("online"), op3("online")], ["same", "same"]);
await settle();
check("without asking again", [notices.length, wentOnline], [1, 1]);
check("really away again and back: idle since then, as any other time", [op3("idle", AWAY + 9, true), op3("online")], ["same", ["idle", AWAY + 9, false, 1]]);
await settle();
check("and it asks again", notices.length, 2);
await press("button");
check("away again before Phoenix sent it: that idle goes out, and back asks", [wentOnline, op3("idle", AWAY + 20, true), op3("online")], [2, "same", ["idle", AWAY + 20, false, 1]]);
await settle();
await press("button");
check("Do Not Disturb picked before Phoenix sent it: that goes out", [wentOnline, op3("dnd"), op3("dnd")], [3, "same", "same"]);
for (const picked of ["dnd", "invisible", "idle"]) {
    op3("online"); op3("idle", AWAY, true); op3("online"); await settle();
    const old = notices.at(-1).id, was = wentOnline;
    op3(picked);
    C.noticeEvent(old, "button"); await settle();
    Plugin.settings.store.remainInIdle = false; await settle();
    Plugin.settings.store.remainInIdle = true;
    enabled = false; C.sync(); await settle();
    enabled = true; C.sync(); await settle();
    check(`${picked} picked while it was held: neither the button nor switching off asks for anything`, wentOnline, was);
}
wentOnline = 1; notices.length = 1;
op3("idle", AWAY, true); op3("online"); await settle();
await press("close");
check("dismissed: stays idle", op3("online"), ["idle", AWAY, false, 1]);
check("away again and back: asks again", [op3("idle", AWAY + 50, true), op3("online")], ["same", ["idle", AWAY + 50, false, 1]]);
await settle();
check("(a new notice)", notices.length, 3);
check("picking a status ends it", [op3("dnd"), op3("online")], ["same", "same"]);
await settle();
check("and takes the notice away", cleared.includes(notices[2].id), true);
check("a picked idle isn't held: online after it goes out", [op3("idle"), op3("online")], ["same", "same"]);
check("do not disturb, away and back: left alone", [op3("dnd"), op3("idle", AWAY, true), op3("dnd")], ["same", "same", "same"]);
op3("online"); op3("idle", AWAY, true); op3("online"); await settle();
Plugin.settings.store.remainInIdle = false; await settle();
check("the setting switched off while held: goes online", [wentOnline, op3("online")], [2, "same"]);
check("and away and back after it goes out as it is", [op3("idle", AWAY + 60, true), op3("online")], ["same", "same"]);
Plugin.settings.store.remainInIdle = true;
op3("online"); op3("idle", AWAY, true); op3("online"); await settle();
enabled = false; C.sync(); await settle();
check("the plugin switched off while held: goes online", [wentOnline, op3("online")], [3, "same"]);
check("and away and back after it goes out as it is", [op3("idle", AWAY + 70, true), op3("online")], ["same", "same"]);
enabled = true; C.sync();
check("on again: away and back is held again", [op3("online"), op3("idle", AWAY + 80, true), op3("online")], ["same", "same", ["idle", AWAY + 80, false, 1]]);
op3("dnd"); await settle();
Plugin.settings.store.idleTimeout = 0;
check("never idle: nothing to hold", [op3("online"), op3("idle", AWAY, true), op3("online")], ["same", ["online", 0, true, 1], "same"]);

// ---- the first time away after a start: signing in says "unknown", not the status you picked ----
const fresh = async (idleTimeout = 1) => {
    bootFresh = bootCinder({ now: () => 1000, pluginEnabled: () => true, settingGet: (_p, k) => ({ remainInIdle: true, idleTimeout })[k],
        nativeHelpers: plugin => plugin === "CustomIdle" ? '["timerFound","canRemain","goOnline"]' : "[]",
        nativeCall: (_p, name) => { if (name === "goOnline") went++; return "true"; },
        noticeShow: (id, text, button) => { ids.push(id); asked.push(button); return true; }, noticeClear: () => {} });
    const [{ default: P }, { accountGeneration }] = await bundle(["plugins/customIdle/index.ts", "cinder/stores"]);
    Object.assign(bootFresh, { settings: P.settings.store, accountGeneration });
    bootFresh.sync();
    asked.length = 0;
};
const asked = [], ids = [];
let bootFresh, went = 0;
const send = (op, status, since = 0, afk = false) => {
    const p = { status, since, activities, afk };
    const r = bootFresh.intercept(`send:${op}`, JSON.stringify({ op, d: op === 2 ? { token: "x", presence: p } : p }));
    if (!r) return "same";
    const d = JSON.parse(r).d, q = op === 2 ? d.presence : d;
    return [q.status, q.since, q.afk];
};
const settled = async () => { for (let i = 0; i < 3; i++) { bootFresh.tick(); await new Promise(r => setImmediate(r)); } };
await fresh();
check("signed in, away, back: still idle to others", [send(2, "unknown"), send(3, "idle", AWAY, true), send(3, "online")], ["same", "same", ["idle", AWAY, false]]);
await settled();
check("and the notice asks", asked, ["Go online"]);
check("signed in anew meanwhile: still idle", send(2, "unknown"), ["idle", AWAY, false]);
await fresh();
check("an idle you had picked: back is idle again, nothing held", [send(2, "unknown"), send(3, "idle", AWAY, true), send(3, "idle"), send(3, "online")], ["same", "same", "same", "same"]);
await settled();
check("and nothing asks", asked, []);
await fresh();
check("signing in anew keeps what is known", [send(3, "online"), send(2, "unknown"), send(3, "idle", AWAY, true), send(3, "online")], ["same", "same", "same", ["idle", AWAY, false]]);

// ---- another account: what was held was the other one's ----
await fresh();
const ready = id => bootFresh.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: `user${id}` }, session_id: `s${id}`,
    users: [], guilds: [], private_channels: [], relationships: [], read_state: { entries: [], partial: false }, sessions: [] } }));
ready("1"); await settled();
send(3, "online"); send(3, "idle", AWAY, true); send(3, "online"); await settled();
check("signed in and held", [asked, went], [["Go online"], 0]);
const first = ids.at(-1), generation = bootFresh.accountGeneration();
ready("1"); await settled();
check("connected anew as the same account: still held", send(3, "online"), ["idle", AWAY, false]);
ready("2");
bootFresh.noticeEvent(first, "button"); await settled();
check("a click that comes after the switch asks for nothing", [bootFresh.accountGeneration() > generation, went], [true, 0]);
bootFresh.settings.remainInIdle = false; await settled();
check("and the new account's status goes out as it is", [send(3, "online"), went], ["same", 0]);

// The status picked in the first account says nothing about the second's: signing in only says "unknown".
const switched = async (picked, idleTimeout) => {
    await fresh(idleTimeout);
    ready("1"); await settled();
    send(3, picked); send(2, "unknown"); ready("2"); await settled();
};
await switched("online", 0);
check("never idle, the first account online, the second idle: that one's idle stays idle", [send(3, "idle", AWAY, true), send(3, "idle")], ["same", "same"]);
check("until it was seen online", [send(3, "online"), send(3, "idle", AWAY, true)], ["same", ["online", 0, true]]);
send(2, "unknown"); ready("2"); await settled();
check("the same account connecting anew keeps what it picked", send(3, "idle", AWAY, true), ["online", 0, true]);
for (const picked of ["dnd", "invisible", "idle"]) {
    await switched(picked);
    check(`the first account ${picked}, the second online: back the first time is still idle to others`, [send(3, "idle", AWAY, true), send(3, "online")], ["same", ["idle", AWAY, false]]);
    await settled();
    check("... and it asks", asked, ["Go online"]);
}

// ---- the setting only offers what works ----
const option = async value => {
    found = value;
    // A plugin's helpers are asked for once, so a Cinder of its own for each.
    bootCinder({ now: () => 1000, pluginEnabled: () => true, settingGet: () => undefined,
        nativeHelpers: () => found === undefined ? "[]" : '["timerFound","canRemain","goOnline"]', nativeCall: () => JSON.stringify(found) });
    const { default: P } = await bundle("plugins/customIdle/index.ts");
    return { keys: Object.keys(P.settings.def), ...P.settings.def.idleTimeout, off: !P.enabledByDefault };
};
let o = await option(true);
check("two options, off by default, 10 minutes like Phoenix's own", [o.keys, o.off, o.default], [["idleTimeout", "remainInIdle"], true, 10]);
check("the timer was found: also a minute, up to an hour", [o.markers.slice(0, 6), o.markers.at(-1)], [[0, 1, 2, 3, 5, 10], 60]);
check("a working timer allows a time between markers", o.stickToMarkers, false);
check("the panel explains the shortest active timeout", o.description.includes("round up to one minute"), true);
check("and it says what a short time does to the phone", [/notifications on your phone/.test(o.description), /don't work/.test(o.description)], [true, false]);
for (const [name, value] of [["not found on this build", false], ["no native side (macOS)", undefined]]) {
    o = await option(value);
    check(`${name}: no "remain in idle"`, o.keys, ["idleTimeout"]);
    check(`${name}: no custom time without the timer`, o.stickToMarkers, true);
    check(`${name}: only never and Phoenix's 10 minutes, and it says so`, [o.markers, /Other times don't work/.test(o.description), /phone/.test(o.description)], [[0, 10], true, false]);
}

const native = fs.readFileSync(path.join(R, "plugins/customIdle/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"CustomIdle", start, true\}/.test(native), /cinder_plugin_enabled\("CustomIdle", false\)/.test(native)],
    [true, true]);
// What goOnline() does is in test/customidle_native_test.cpp.
check("remain in idle needs both: what tells of it, and the way back online", /"canRemain", \[\][^\n]*idle_state_set\(\) && presence_send\(\)/.test(native), true);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
const patcher = fs.readFileSync(path.join(R, "../patcher/phxpatch.py"), "utf8");
check("idle_timer_poll: looked up by the plugin and declared for the patcher",
    [native.includes('cinder_symbol_opt("idle_timer_poll")'), decls.includes('("idle_timer_poll", "w", "")')], [true, true]);
check("idle_state_set and presence_send too", ["idle_state_set", "presence_send"].map(n =>
    native.includes(`cinder_symbol_opt("${n}")`) && decls.includes(`("${n}", "w", "")`) && patcher.includes(`SYMBOLS.append(("${n}", sym_${n},`)), [true, true]);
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
