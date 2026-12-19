// Node test: Cinder's plugin host (js/cinder.js and the js/ modules around it). What a plugin can
// rely on when things go wrong or go away: a plugin whose start() throws is not started; errors in
// async hooks are logged with the plugin's name; removed interceptors and listeners stop costing
// the gateway thread (each native want has its unwant); an unreadable datastore.json is never
// written over; message menu items with long ids run; settings reads are cached while settings.json
// is unchanged; plus the smaller cases (message click listeners, notices, hover, favourite emoji,
// this client's voice channel). Run: node runtime/test/pluginhost_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-pluginhost-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `
import definePlugin from "@utils/types";
import { definePluginSettings } from "@api/Settings";
export { addGatewayInterceptor, removeGatewayInterceptor, addGatewaySendInterceptor } from "@api/Gateway";
export { addHttpInterceptor } from "@api/Http";
export { FluxDispatcher } from "@webpack/common";
export { addContextMenuPatch } from "@api/ContextMenu";
export { addMessageClickListener, removeMessageClickListener } from "@api/MessageEvents";
export { showNotice, popNotice } from "@api/Notices";
export { addSlotRenderer, removeSlotRenderer } from "cinder/ui";
export { EmojiStore, SelectedChannelStore } from "cinder/stores";
export const calls = [];
export const Throws = definePlugin({
    name: "Throws",
    flux: { TYPING_START() { calls.push("Throws flux"); } },
    start() { calls.push("Throws start"); throw new Error("boom"); },
    stop() { calls.push("Throws stop"); },
});
export const AsyncThrows = definePlugin({
    name: "AsyncThrows",
    async start() { throw new Error("async boom"); },
});
export const settings = definePluginSettings({ word: { type: 0, default: "hi" }, list: { type: 7, default: [] } });
export const Menus = definePlugin({
    name: "Menus",
    settings,
    contextMenus: {
        message(children) {
            children.push({ $$typeof: 0, type: "MenuItem", props: { id: "a-menu-item-id-longer-than-23-bytes", label: "Long", action() { calls.push("long action"); } } });
            children.push({ $$typeof: 0, type: "MenuItem", props: { id: "async-item", label: "Async", async action() { throw new Error("menu boom"); } } });
        },
    },
    onMessageClick() { calls.push("plugin click"); },
});
`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error" });
const dsEntry = path.join(tmp, "ds.js");
fs.writeFileSync(dsEntry, `export { get, set } from "@api/DataStore";`);
const dsBundle = path.join(tmp, "ds.mjs");
await build({ entryPoints: [dsEntry], bundle: true, format: "esm", outfile: dsBundle, alias, resolveExtensions: [".js"], logLevel: "error" });

const stored = new Map();
const logs = [], wants = new Map(), uiSets = new Map(), notices = [];
let now = 1000, gen = 1, settingGets = 0, pointerInside = true;
let dataFile = "{}", dataSaves = [], keepBad = () => "datastore.json.bad-1";
const restQueue = [];   // [{ id, method, url }]: answered by the test
const want = (k, d) => wants.set(k, (wants.get(k) ?? 0) + d);
const enabled = new Set(["Throws", "AsyncThrows", "Menus"]);
const nativeBase = {
    now: () => now, log: (level, msg) => logs.push(`${level} ${msg}`),
    pluginEnabled: name => enabled.has(name),
    settingGet: (p, k) => { settingGets++; return stored.get(`${p}.${k}`); },
    settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); gen++; return true; },
    settingsGen: () => gen,
    gatewayWant: k => want(k, 1), gatewayUnwant: k => want(k, -1),
    fluxWant: k => want("flux:" + k, 1), fluxUnwant: k => want("flux:" + k, -1),
    dataLoad: () => dataFile, dataSave: v => { dataSaves.push(v); return true; },
    dataKeepBad: () => keepBad(),
    uiSet: (slot, json) => uiSets.set(slot, json), pointerInside: () => pointerInside,
    noticeShow: (id, text) => { notices.push(text); return true; },
    rest: (id, method, url) => { restQueue.push({ id, method, url }); return true; },
};
globalThis.__native = new Proxy(nativeBase, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const M = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const after = async ms => { now += ms; C.tick(); await flush(); };
const logged = s => logs.some(l => l.includes(s));
const balance = () => Object.fromEntries([...wants].filter(([, v]) => v));
await flush();

// ---- start() that throws ---------------------------------------------------------------------
check("start() threw: not started, its stop() undid what it did, logged", [M.Throws.started, M.calls.slice(), logged("Throws start:"), logged("plugin Throws failed to start")],
    [false, ["Throws start", "Throws stop"], true, true]);
C.flux("TYPING_START", JSON.stringify({ op: 0, t: "TYPING_START", d: { channel_id: "1", user_id: "2" } }));
check("its flux handlers do not run", M.calls.includes("Throws flux"), false);
M.calls.length = 0;
C.sync();
check("not tried again on the next sync (every settings change)", M.calls, []);
enabled.delete("Throws"); C.sync(); enabled.add("Throws"); C.sync();
check("tried again once turned off and on", M.calls, ["Throws start", "Throws stop"]);
check("an async start() that rejects: logged under the plugin's name", logged("AsyncThrows start: Error: async boom"), true);

// ---- want / unwant ---------------------------------------------------------------------------
const before = balance();
const fn = d => d, fn2 = d => d;
M.addGatewayInterceptor("MESSAGE_CREATE", fn);
M.addGatewayInterceptor("MESSAGE_CREATE", fn);   // the same function twice: one handler
const off2 = M.addGatewayInterceptor("MESSAGE_CREATE", fn2);
check("gateway interceptors: one want per handler", wants.get("MESSAGE_CREATE"), 2);
M.removeGatewayInterceptor("MESSAGE_CREATE", fn);
off2(); off2();   // an unhook run twice gives back only its own want
check("removed: nothing wanted any more (no copy of every message on the gateway thread)", wants.get("MESSAGE_CREATE"), 0);
const offSend = M.addGatewaySendInterceptor("PRESENCE_UPDATE", fn);
const offHttp = M.addHttpInterceptor("request", "POST /x/:id", fn);
const sub = () => { };
M.FluxDispatcher.subscribe("CALL_CREATE", sub);
M.FluxDispatcher.subscribe("CALL_CREATE", sub);
check("send, http and flux: wanted", [wants.get("send:3"), wants.get("req:POST /x/:id"), wants.get("flux:CALL_CREATE")], [1, 1, 1]);
offSend(); offHttp(); M.FluxDispatcher.unsubscribe("CALL_CREATE", sub); M.FluxDispatcher.unsubscribe("CALL_CREATE", sub);
check("all removed: back to what Cinder itself wants", balance(), before);
M.FluxDispatcher.subscribe("MESSAGE_CREATE", sub);
M.FluxDispatcher.unsubscribe("MESSAGE_CREATE", sub);
check("unsubscribing keeps the stores' own want", wants.get("flux:MESSAGE_CREATE"), before["flux:MESSAGE_CREATE"]);

// ---- gateway: null and false drop (as onOpenLink's false cancels), undefined keeps ---------------
const offs = [M.addGatewayInterceptor("X_EVENT", () => false)];
check("false drops the event", C.intercept("X_EVENT", JSON.stringify({ op: 0, t: "X_EVENT", d: { a: 1 } })), "DROP");
offs.forEach(f => f());
M.addGatewayInterceptor("Y_EVENT", () => undefined);
check("undefined keeps it", C.intercept("Y_EVENT", JSON.stringify({ op: 0, t: "Y_EVENT", d: { a: 1 } })), "");

// ---- message menu ---------------------------------------------------------------------------
const menu = JSON.parse(C.messageMenu("Menus", JSON.stringify({ id: "5", channel_id: "1", content: "x" })));
const long = menu.add.find(i => i.label === "Long");
check("a long id goes to Phoenix cut to 23 bytes", [long.id, Buffer.byteLength(long.id)], ["a-menu-item-id-longer-t", 23]);
M.calls.length = 0;
C.menuAction("Menus", long.id);   // Phoenix gives the click back with the id it kept
check("and its click runs the action", M.calls, ["long action"]);
C.menuAction("Menus", "async-item");
await flush();
check("an async action that rejects: logged with the plugin and item", logged("Menus menu action async-item: Error: menu boom"), true);

// ---- timers ---------------------------------------------------------------------------------
setTimeout(async () => { throw new Error("timer boom"); }, 10);
await after(20);
check("an async timer callback that rejects: logged", logged("timer: Error: timer boom"), true);

// ---- message click listeners ------------------------------------------------------------------
M.calls.length = 0;
const listener = () => M.calls.push("listener click");
M.addMessageClickListener(listener);
C.messageClick(JSON.stringify({ id: "5", channel_id: "1", author: { id: "2" } }), "2", "{}");
check("addMessageClickListener: called, and the plugin's onMessageClick once", M.calls, ["plugin click", "listener click"]);
M.removeMessageClickListener(listener);

// ---- addContextMenuPatch outside start() ----------------------------------------------------
M.addContextMenuPatch("user-context", () => { });
check("addContextMenuPatch outside start(): logged, not silent", logged("addContextMenuPatch(\"user-context\") outside a plugin's start()"), true);

// ---- settings cache ---------------------------------------------------------------------------
const store = M.settings.store;
store.word;
settingGets = 0;
for (let i = 0; i < 100; i++) store.word;
check("settings.store reads while settings.json is unchanged: no settingGet (copy + JSON.parse)", settingGets, 0);
stored.set("Menus.word", JSON.stringify("changed outside")); gen++;
check("changed from elsewhere (the generation moved): read again", store.word, "changed outside");
store.word = "set here";
check("set through the store: read back", store.word, "set here");
store.list.push(1);
store.list.push(2);
check("an object setting changed in place: saved, read back", [JSON.parse(stored.get("Menus.list")), [...store.list]], [[1, 2], [1, 2]]);

// ---- DataStore ---------------------------------------------------------------------------------
dataFile = "{ not json";
const DS = await import(pathToFileURL(dsBundle).href + "?bad");
await DS.set("k", 1);
await after(300);
check("unreadable datastore.json: set aside first, logged, then saved", [logged("kept as datastore.json.bad-1"), dataSaves.length], [true, 1]);
dataSaves = [];
keepBad = () => false;
const DS2 = await import(pathToFileURL(dsBundle).href + "?cannot-keep");
await DS2.set("k", 1);
await after(300);
check("and when it cannot be set aside: never saved over (logged)", [dataSaves.length, logged("not saved this session")], [0, true]);
dataFile = "{\"VencordStore\":{\"a\":1}}";
const DS3 = await import(pathToFileURL(dsBundle).href + "?good");
check("a good file reads as before", await DS3.get("a"), 1);

// ---- notices ---------------------------------------------------------------------------------
M.showNotice({ message: "first", buttonText: "ok", callback() { } });
const popping = M.popNotice();
let clicked = false;
M.showNotice({ message: "second", buttonText: "go", callback() { clicked = true; } });
await popping;
C.noticeEvent(2, "button");
check("a notice shown while popNotice awaited stays the current one (its button works)", [notices, clicked], [["first", "second"], true]);

// ---- hover on a removed slot -----------------------------------------------------------------
let enters = 0, leaves = 0;
const render = () => C.h("div", { onMouseEnter() { enters++; }, onMouseLeave() { leaves++; } }, "x");
M.addSlotRenderer("test-slot", render);
await after(300);
const clickId = JSON.parse(uiSets.get("test-slot")).click;
C.uiClick(clickId, 3);
M.removeSlotRenderer("test-slot", render);
pointerInside = false;
await after(250); await after(250);
check("hovered, then its slot removed: no leave from a gone element later", [enters, leaves], [1, 0]);
pointerInside = true;

// ---- favourite emoji ----------------------------------------------------------------------------
const favProto = (...ids) => {
    const inner = ids.flatMap(id => [0x0a, id.length, ...Buffer.from(id)]);
    return Buffer.from([0x2a, inner.length, ...inner]).toString("base64");
};
const answer = (match, status, body, error = "") => {
    const i = restQueue.findIndex(r => r.url.includes(match));
    if (i < 0) return false;
    const [r] = restQueue.splice(i, 1);
    globalThis.__cinderRestDone(r.id, String(status), body === undefined ? "" : JSON.stringify(body), error);
    return true;
};
const favs = () => M.EmojiStore.getDisambiguatedEmojiContext().favoriteEmojisWithoutFetchingLatest;
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "100" }, session_id: "s-desktop", guilds: [] } }));
restQueue.length = 0;
const favAsks = () => restQueue.filter(r => r.url === "/users/@me/settings-proto/2").length;
favs();
await after(1);
answer("settings-proto/2", 0, undefined, "network");
await flush();
favs(); await after(1000); favs(); await after(1000);
check("favourites: a failed request is not taken as an empty list, nor asked again at once", [favAsks(), favs()], [0, []]);
await after(60_000);
favs();
await after(1);
const asked = favAsks() === 1;
C.flux("USER_SETTINGS_PROTO_UPDATE", JSON.stringify({ op: 0, t: "USER_SETTINGS_PROTO_UPDATE", d: { settings: { type: 2, proto: favProto("111", "222") }, partial: false } }));
answer("settings-proto/2", 200, { settings: favProto("old") });
await flush();
check("favourites: asked again a minute later; a slow answer does not replace the newer list the gateway gave", [asked, favs()], [true, ["111", "222"]]);

// ---- this client's voice channel (CallTimer) --------------------------------------------------
const voice = (session, channel) => C.flux("VOICE_STATE_UPDATE", JSON.stringify({ op: 0, t: "VOICE_STATE_UPDATE", d: { user_id: "100", session_id: session, channel_id: channel, guild_id: "9" } }));
voice("s-desktop", "vc1");
await after(5000);
const elapsed = () => +C.voiceElapsed();
check("in voice here: the call timer runs", elapsed() >= 5000, true);
voice("s-phone", "vc1");
check("the phone takes the voice state: this client is not in voice (timer off, as getVoiceChannelId)", [elapsed(), M.SelectedChannelStore.getVoiceChannelId()], [-1, undefined]);
voice("s-desktop", "vc1");
await after(1000);
voice("s-desktop", "vc1");   // a mute toggle: same channel, timer keeps running
check("back here, and a state update in the same channel does not restart it", elapsed() >= 1000, true);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
