// Node test: timers belong to the plugin that made them and are cleared when it stops (js/cinder.js,
// "owners"). A plugin's setTimeout/setInterval is its own when made from code the host runs as
// that plugin (start, flux handlers, menu actions, clicks, keybinds, commands, store listeners,
// its timers' callbacks, promise continuations); a shared module's timer (stores, DataStore, UI)
// is nobody's, even when a plugin's call first starts it, and outlives that plugin's stop.
// A plugin that is off sets no timers (code of it still running after stop()), except in its stop().
// The plugins' own code is compiled as tools/build_plugins.mjs compiles it (async/await lowered to
// .then); Cinder's js/ modules keep native async, as they are embedded.
// Run: node runtime/test/plugintimers_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build, transform } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-plugintimers-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `
import definePlugin from "@utils/types";
import { set as dsSet } from "@api/DataStore";
import { addMessageClickListener, removeMessageClickListener } from "@api/MessageEvents";
import { addGatewayInterceptor } from "@api/Gateway";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";
import { sleep } from "@utils/misc";
import "@api/Commands";
import { FluxDispatcher } from "@webpack/common";
import { EmojiStore } from "cinder/stores";
const C = globalThis.__cinder;
export const ticks = {};
export const owners = {};
const tick = k => { ticks[k] = (ticks[k] ?? 0) + 1; owners[k] = C.currentOwner(); };
export const favProto = ids => {
    const inner = ids.flatMap(id => [0x0a, id.length, ...[...id].map(c => c.charCodeAt(0))]);
    return btoa(String.fromCharCode(0x2a, inner.length, ...inner));
};

// Forgets its interval in stop().
export const Leaky = definePlugin({ name: "Leaky", start() { setInterval(() => tick("leaky"), 100); } });
// Clears its own interval, and schedules a cleanup that must still run after stop() (and that
// tries to schedule one more, which a plugin that is off does not get).
export const Tidy = definePlugin({
    name: "Tidy",
    start() { this.t = setInterval(() => tick("tidy"), 100); },
    stop() { clearInterval(this.t); setTimeout(() => { tick("tidy cleanup"); setTimeout(() => tick("tidy again"), 50); }, 50); },
});
// Polls: each answer schedules the next poll. Turned off while a request is out.
export const poller = { answer: null };
export const Poller = definePlugin({
    name: "Poller",
    start() { this.poll(); },
    poll() {
        new Promise(r => { poller.answer = r; }).then(() => setTimeout(() => { tick("poll"); this.poll(); }, 100));
    },
});
// A setting's onChange that debounces with a timer: works while the plugin is off too.
export const Settled = definePlugin({
    name: "Settled",
    options: { word: { type: 0, default: "", onChange() { setTimeout(() => { tick("onChange"); }, 50); } } },
});
// Starts shared timers from its start(): the DataStore save and the emoji store's first load.
export const Sharer = definePlugin({
    name: "Sharer",
    start() { dsSet("k", 1); EmojiStore.getDisambiguatedEmojiContext(); },
});
// Timers from a flux handler, and from inside that timer's callback.
export const Fluxy = definePlugin({
    name: "Fluxy",
    flux: {
        TYPING_START() {
            setInterval(() => { tick("flux interval"); if (!this.inner) this.inner = setInterval(() => tick("flux inner"), 100); }, 100);
        },
        // Another plugin's store listener runs because of this dispatch: it must not be Fluxy's.
        CALL_CREATE() {
            FluxDispatcher.dispatch({ type: "USER_SETTINGS_PROTO_UPDATE", settings: { type: 2, proto: favProto(["9"]) }, partial: false });
        },
    },
});
export const Listener = definePlugin({
    name: "Listener",
    start() { EmojiStore.addChangeListener(this.fn = () => { if (!this.t) this.t = setInterval(() => tick("store listener"), 100); }); },
});
// Promise continuations: .then, and await (lowered by the build), and sleep().
export const Later = definePlugin({
    name: "Later",
    async start() {
        Promise.resolve().then(() => setInterval(() => tick("then"), 100));
        await null;
        setInterval(() => tick("await"), 100);
        await sleep(50);
        setInterval(() => tick("after sleep"), 100);
    },
});
// Host-dispatched entry points: menu action, message click listener, keybind, command, UI click.
export const Entries = definePlugin({
    name: "Entries",
    contextMenus: {
        message(children) {
            children.push({ $$typeof: 0, type: "MenuItem", props: { id: "go", label: "Go", action() { setInterval(() => tick("menu"), 100); } } });
        },
    },
    keybinds: [{ key: "k", ctrl: true }],
    onKeyDown() { setInterval(() => tick("keybind"), 100); },
    commands: [{ name: "ownedcmd", description: "x", options: [], execute() { setInterval(() => tick("command"), 100); } }],
    start() {
        addMessageClickListener(this.click = () => { setInterval(() => tick("click listener"), 100); });
        addGatewayInterceptor("X_EVENT", this.gw = () => { setInterval(() => tick("interceptor"), 100); });
        addSlotRenderer("timers-slot", this.render = () => C.h("div", { onClick() { setInterval(() => tick("ui click"), 100); } }, "x"));
    },
    stop() { removeMessageClickListener(this.click); removeSlotRenderer("timers-slot", this.render); },
});
// start() throws after setting an interval.
export const Broken = definePlugin({ name: "Broken", start() { setInterval(() => tick("broken"), 100); throw new Error("no"); } });
`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
// As tools/build_plugins.mjs: the plugins' own async/await lowered, Cinder's js/ modules as they are.
const lowered = await transform(fs.readFileSync(entry, "utf8"), { loader: "js", format: "esm", supported: { "async-await": false, "async-generator": false, "for-await": false } });
fs.writeFileSync(entry, lowered.code);
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".js"], logLevel: "error" });

const logs = [], stored = new Map(), uiSets = new Map(), restQueue = [];
let now = 1000, gen = 1, dataSaves = 0;
const enabled = new Set(["Leaky", "Tidy", "Poller", "Fluxy", "Listener", "Later", "Entries", "Broken"]);
const nativeBase = {
    now: () => now, log: (level, msg) => logs.push(`${level} ${msg}`),
    pluginEnabled: name => enabled.has(name),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); gen++; return true; },
    settingsGen: () => gen,
    dataLoad: () => "{}", dataSave: () => { dataSaves++; return true; },
    uiSet: (slot, json) => uiSets.set(slot, json),
    rest: (id, method, url) => { restQueue.push({ id, method, url }); return true; },
};
globalThis.__native = new Proxy(nativeBase, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const M = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const after = async ms => { for (let t = 0; t < ms; t += 50) { now += 50; C.tick(); await flush(); } };
const logged = s => logs.some(l => l.includes(s));
const ticks = k => M.ticks[k] ?? 0;
const stop = name => { enabled.delete(name); C.sync(); };
// Ticks of `key` while `ms` pass.
const runs = async (key, ms = 300) => { const a = ticks(key); await after(ms); return ticks(key) - a; };

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "100" }, session_id: "s", guilds: [] } }));
C.sync();
await flush();

// ---- a leaked interval ------------------------------------------------------------------------
check("a plugin's interval runs as the plugin", [await runs("leaky") > 0, M.owners.leaky], [true, "Leaky"]);
stop("Leaky");
check("its stop() forgot it: cleared on stop", await runs("leaky"), 0);
check("and logged with the plugin's name and count", logged("plugin Leaky stopped; it left 1 timer(s) running, cleared"), true);

// ---- stop() schedules a cleanup --------------------------------------------------------------
stop("Tidy");
await after(100);
check("a timer stop() sets still runs (as the plugin)", [ticks("tidy cleanup"), M.owners["tidy cleanup"]], [1, "Tidy"]);
await after(100);
check("but a timer that cleanup sets is not set: the plugin is off", [ticks("tidy again"), logged("plugin Tidy is off: a timer it set after its stop() was not set")], [0, true]);
check("a plugin that cleared its own timers: nothing to report", logged("plugin Tidy stopped;"), false);

// ---- code still running after stop() --------------------------------------------------------------
M.poller.answer(); await after(150);
M.poller.answer(); await after(150);
check("a poll loop runs as the plugin", [ticks("poll"), M.owners.poll], [2, "Poller"]);
stop("Poller");
M.poller.answer();   // the request that was out when it stopped answers now
check("turned off with a request out: the answer's next poll is not set", await runs("poll", 500), 0);

// ---- settings code while the plugin is off ---------------------------------------------------------
M.Settled.settings.store.word = "x";
await after(100);
check("a setting's onChange while its plugin is off: its timer runs, as no plugin", [ticks("onChange"), M.owners.onChange], [1, null]);

// ---- shared modules' timers outlive the plugin that started them -----------------------------
restQueue.length = 0;
const saves = dataSaves;
enabled.add("Sharer"); C.syncOne("Sharer");
stop("Sharer");   // stopped before the save (250 ms) and the emoji load (0 ms) were due
await after(300);
check("DataStore's save, first asked for by a plugin that then stopped, still happens", dataSaves - saves, 1);
check("the emoji store's first load, started from a plugin's start(), still happens", restQueue.some(r => r.url === "/users/@me/settings-proto/2"), true);
check("nothing of Sharer's own was left", logged("plugin Sharer stopped;"), false);

// ---- flux handlers, and timers made in timer callbacks ---------------------------------------
C.flux("TYPING_START", JSON.stringify({ op: 0, t: "TYPING_START", d: { channel_id: "1", user_id: "2" } }));
await after(300);
check("a timer made in a flux handler, and one made in its callback: both the plugin's",
    [M.owners["flux interval"], M.owners["flux inner"]], ["Fluxy", "Fluxy"]);

// ---- one plugin's dispatch runs another plugin's store listener ------------------------------
C.flux("CALL_CREATE", JSON.stringify({ op: 0, t: "CALL_CREATE", d: { channel_id: "1" } }));
await after(200);
check("a store listener run by another plugin's dispatch: the listener's plugin owns its timer", M.owners["store listener"], "Listener");
stop("Fluxy");
check("Fluxy's handler timers cleared (both)", [await runs("flux interval"), await runs("flux inner")], [0, 0]);
check("Fluxy's stop leaves Listener's timer running", await runs("store listener") > 0, true);
stop("Listener");
check("cleared when Listener stops", await runs("store listener"), 0);

// ---- promise continuations ---------------------------------------------------------------------
await after(100);
check("timers made after .then, after await, after await sleep(): the plugin's",
    [M.owners.then, M.owners.await, M.owners["after sleep"]], ["Later", "Later", "Later"]);
stop("Later");
check("and cleared on stop", [await runs("then"), await runs("await"), await runs("after sleep")], [0, 0, 0]);

// ---- host entry points -----------------------------------------------------------------------
const menu = JSON.parse(C.messageMenu("Entries", JSON.stringify({ id: "5", channel_id: "1", content: "x" })));
C.menuAction("Entries", menu.add.find(i => i.label === "Go").id);
C.messageClick(JSON.stringify({ id: "5", channel_id: "1", author: { id: "2" } }), "1", "{}");
C.keyDown("75", "1", false);
C.runCommand("/ownedcmd", "1");
C.intercept("X_EVENT", JSON.stringify({ op: 0, t: "X_EVENT", d: {} }));
await after(300);
C.uiClick(JSON.parse(uiSets.get("timers-slot")).click, 0);
await after(300);
const entries = ["menu", "click listener", "keybind", "command", "interceptor", "ui click"];
check("menu action, message click listener, keybind, command, gateway interceptor, UI click: the plugin's",
    entries.map(k => M.owners[k]), entries.map(() => "Entries"));
stop("Entries");
await after(100);
const counts = {};
for (const k of entries) counts[k] = await runs(k, 200);
check("all cleared on stop", counts, Object.fromEntries(entries.map(k => [k, 0])));
check("logged with the count", logged("plugin Entries stopped; it left 6 timer(s) running, cleared"), true);

// ---- start() that throws ---------------------------------------------------------------------
check("a start() that threw: its interval is cleared with it", [M.Broken.started, await runs("broken")], [false, 0]);

// ---- unowned timers ----------------------------------------------------------------------------
setTimeout(() => { M.owners.top = C.currentOwner(); }, 10);
C.runAs("Leaky", () => C.timers.setTimeout(() => { M.owners.shared = C.currentOwner(); }, 10));
await after(50);
check("a timer of no plugin (top level, or a shared module's on a plugin's stack) runs as no plugin", [M.owners.top, M.owners.shared], [null, null]);

// ---- the limit: native await (a user plugin loaded as plain JS) ---------------------------------
const Raw = C.definePlugin({
    name: "RawAwait",
    async start() { await null; setInterval(() => { M.ticks.raw = (M.ticks.raw ?? 0) + 1; M.owners.raw = C.currentOwner(); }, 100); },
});
enabled.add("RawAwait"); C.syncOne("RawAwait");
await after(200);
stop("RawAwait");
check("known limit: after a native await (not lowered) a timer is no plugin's, and outlives the stop",
    [Raw.started, M.owners.raw, await runs("raw") > 0], [false, null, true]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
