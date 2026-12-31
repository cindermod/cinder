// Node test: KeepCurrentChannel through the real cinder.js, with the native side faked. Run:
// node runtime/test/keepCurrentChannel_test.mjs, or all tests: node runtime/test/run_all.mjs
// (needs npm install in runtime/tools).
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

// The plugin bundled with Cinder's own js/ modules ("@webpack/common", "@api/...", ...), after the
// modules Cinder loads at startup (core/js.cpp's boot list): they wire up plugin fields such as
// onBeforeMessageSend.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-keepCurrentChannel-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    ...["cinder/collate", "cinder/url", "cinder/stores", "cinder/ui", "@api/MessageEvents", "@api/MessageAccessories", "@api/ChatButtons"].map(m => `import "${m}";`),
    `export * as DataStore from "@api/DataStore";`,
    `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/keepCurrentChannel/index.ts"))};`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

// The native side: settings in a Map, a saved channel in the DataStore file, and the links
// __native.navigate was asked to open.
const stored = new Map();
const navigated = [];
let overlap = false;
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { }, changesHeld: () => overlap,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    dataLoad: () => JSON.stringify({ VencordStore: { KeepCurrentChannel_previousData: { guildId: null, channelId: "200" } } }),
    navigate: path => { navigated.push(path); return true; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
const nodeTimeout = setTimeout;   // cinder.js puts its own timers in its place
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, DataStore } = await import(pathToFileURL(bundle).href);
C.sync();   // starts enabled plugins
const settle = () => new Promise(r => nodeTimeout(r, 0));
const saved = async () => (await DataStore.get("KeepCurrentChannel_previousData")) ?? null;
await settle();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

const READY = () => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" }, session_id: "s1",
    guilds: [{ id: "100", owner_id: "1", roles: [{ id: "100", permissions: "3072" }], channels: [{ id: "200", type: 0 }, { id: "201", type: 0 }] }],
    private_channels: [{ id: "500", type: 1, recipient_ids: ["8"] }],
} }));

check("store key as Vencord's", (await DataStore.keys()).includes("KeepCurrentChannel_previousData"), true);

// Started before READY with channel 200 saved (its server not saved). Phoenix opens its own last
// channel first: that is not saved over 200.
check("before READY: nothing opened yet", navigated, []);
C.paneChannel("500");
await settle();
check("Phoenix's own channel before the restore: not saved", await saved(), { guildId: null, channelId: "200" });
READY();
await settle();
check("once the channel is known: opened, in its server", navigated, ["/channels/100/200"]);

C.paneChannel("200");
await settle();
check("channel changes are saved again", await saved(), { guildId: "100", channelId: "200" });
C.paneChannel("500");
await settle();
check("a DM is saved without a server", await saved(), { guildId: null, channelId: "500" });

// Restarted with the saved channel already open: nothing to do.
Plugin.stop();
await Plugin.start();
await settle();
check("saved channel already open: not opened again", navigated.length, 1);

// Switched on after READY with a stale channel. No second READY is expected.
await DataStore.set("KeepCurrentChannel_previousData", { guildId: "100", channelId: "999" });
Plugin.stop();
await Plugin.start();
await settle();
check("saved channel gone: nothing opened", navigated.length, 1);
C.paneChannel("201");
await settle();
check("and the next channel is saved", await saved(), { guildId: "100", channelId: "201" });

// Restarted after READY: the saved channel is known, so it opens at once.
await DataStore.set("KeepCurrentChannel_previousData", { guildId: "100", channelId: "200" });
Plugin.stop();
await Plugin.start();
await settle();
check("after READY: opened at start", navigated.at(-1), "/channels/100/200");

// A start stopped while reading its saved channel cannot navigate after it was switched off.
Plugin.stop();
const beforeStop = navigated.length;
const pendingStart = Plugin.start();
Plugin.stop();
await pendingStart;
check("stopped during startup", navigated.length, beforeStop);

// Windows 989 live case: nothing saved, started before READY with no channel open: an empty save
// is not written (the first pane report being a CHANNEL_SELECT is in selected_test).
await DataStore.del("KeepCurrentChannel_previousData");
Plugin.stop();
C.setSelected(undefined);
await Plugin.start();
await settle();
check("started with no channel open: nothing saved", await saved(), null);
C.paneChannel("201");
await settle();
check("the next channel opened is saved", await saved(), { guildId: "100", channelId: "201" });
await DataStore.set("KeepCurrentChannel_previousData", { guildId: null, channelId: null });
Plugin.stop();
await Plugin.start();
await settle();
check("an old empty save: the open channel is kept instead", await saved(), { guildId: "100", channelId: "201" });

// Enabling during a resume waits for RESUMED, which has no CONNECTION_OPEN.
Plugin.stop();
await DataStore.set("KeepCurrentChannel_previousData", { guildId: "100", channelId: "999" });
C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: "s1" } }));
await Plugin.start();
C.paneChannel("200");
await settle();
check("no write while resuming", (await saved()).channelId, "999");
C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }));
C.paneChannel("201");
await settle();
check("resumed without a second READY", (await saved()).channelId, "201");

// While switching, the old guild is still in the stores. The new login shares
// that guild, but parts of its channel list arrive in different READY steps.
Plugin.stop();
await DataStore.set("KeepCurrentChannel_previousData", { guildId: "100", channelId: "200" });
const beforeSwitch = navigated.length;
C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
await Plugin.start();
check("the old account still knows the channel", navigated.length, beforeSwitch);
Plugin.stop();
const steps = C.storeSteps("READY", {
    user: { id: "2", username: "other" }, session_id: "s2",
    guilds: [{ id: "101", channels: [] }, { id: "100", channels: [{ id: "200", type: 0 }, { id: "201", type: 0 }] }]
});
check("a READY slice remains", steps.next().done, false);
await Plugin.start();
C.paneChannel("500");
await settle();
check("the first READY slice cannot replace the saved channel", (await saved()).channelId, "200");
Array.from(steps);   // finish feeding the rest of the guilds
C.dispatchFlux("CONNECTION_OPEN", { type: "CONNECTION_OPEN" });
await settle();
check("restored once the new account knows the channel", navigated.slice(beforeSwitch), ["/channels/100/200"]);
C.paneChannel("201");
await settle();
check("saving with the new account", (await saved()).channelId, "201");

// If two sessions overlap, skip this startup restore. Never jump back later.
Plugin.stop();
await DataStore.set("KeepCurrentChannel_previousData", { guildId: "100", channelId: "200" });
const beforeOverlap = navigated.length;
overlap = true;
await Plugin.start();
C.paneChannel("500");
await settle();
check("no write during overlap", (await saved()).channelId, "200");
overlap = false;
C.paneChannel("201");
C.dispatchFlux("CONNECTION_OPEN", { type: "CONNECTION_OPEN" });
await settle();
check("no late navigation when the overlap clears", navigated.length, beforeOverlap);
check("a new selection is saved", (await saved()).channelId, "201");

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
