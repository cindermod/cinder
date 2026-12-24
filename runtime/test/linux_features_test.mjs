// What Linux can't do yet, in the three places that say it: tools/check-plugin/linux.mjs (from patcher/cinder_symbols.py),
// core/health.cpp's kNotHere and what core/vpcore.cpp records. Then every plugin that comes with Cinder on such a host:
// one that can do nothing says so. Run: node runtime/test/linux_features_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { FEATURE_SYMBOLS, linuxStates, symbolPlatforms } from "../tools/check-plugin/linux.mjs";
import { BOOT_IMPORTS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const read = f => fs.readFileSync(path.join(R, f), "utf8").replace(/\r\n/g, "\n");
const states = linuxStates();
const no = Object.keys(states).filter(f => states[f] === "no").sort();

ok("the declarations were read", symbolPlatforms().size > 200, symbolPlatforms().size);
const health = read("core/health.cpp");
const listed = [...health.slice(health.indexOf("kNotHere = {"), health.indexOf("};", health.indexOf("kNotHere = {"))).matchAll(/"([\w.]+)"/g)].map(m => m[1]).sort();
check("core/health.cpp has the same list", listed, no);

const plugins = fs.readdirSync(path.join(R, "plugins")).filter(d => ["index.ts", "index.tsx"].some(f => fs.existsSync(path.join(R, "plugins", d, f))));
const patches = plugins.filter(d => fs.existsSync(path.join(R, "plugins", d, "native.cpp")))
    .flatMap(d => [...read(`plugins/${d}/native.cpp`).matchAll(/^static NativePatch reg\{"(\w+)", (?:\w+|\[\].*), true(?:, "([\w.]+)")?\};/gm)].map(m => [d, m[1], m[2]]));
ok("every NativePatch was read", new Set(patches.map(p => p[0])).size === plugins.filter(d => fs.existsSync(path.join(R, "plugins", d, "native.cpp")) && /NativePatch /.test(read(`plugins/${d}/native.cpp`))).length);

const recorded = new Set(patches.map(p => p[2]).filter(Boolean));
const vpcore = read("core/vpcore.cpp");
for (const m of vpcore.matchAll(/cinder_feature\("([\w.]+)"/g)) recorded.add(m[1]);
for (const m of vpcore.matchAll(/for \(const char\* \w+ : \{([^}]*)\}\) cinder_feature\((.)/g))
    for (const [, f] of m[1].matchAll(/"([\w.]+)"/g)) recorded.add(m[2] === "(" ? `menu.${f}` : f);
for (const f of ["http.request", "message.send", "commands"])   // a body can only be changed, or a command kept back, where the body's own hook is in
    ok(`${f}: needs the hook on a request's body`, vpcore.split("\n").some(l => l.includes(`"${f}"`) && l.includes("cinder_feature(") && l.includes("cinder_rest_bodies_on()")));
const C0 = bootCinder({ now: () => 1000 });
ok("keys: from what platform/linux/keys.cpp could hook", vpcore.includes('cinder_feature("keys", linux_keys_on())'));
check("core/vpcore.cpp records each of them, and nothing cinder.js doesn't know", [Object.keys(FEATURE_SYMBOLS).filter(f => !recorded.has(f)), [...recorded].filter(f => !C0.host.features().includes(f) && !f.startsWith("hook."))], [[], []]);

// The hooks of native.cpp files: one works when every symbol it uses is looked for on Linux (cinder_symbols.py, "l").
const symbols = symbolPlatforms();
const hooks = Object.fromEntries(patches.map(([d, name]) => {
    const used = [...read(`plugins/${d}/native.cpp`).matchAll(/cinder_(?:symbol_opt|symbol|hook)\("(\w+)"/g)].map(m => m[1]).filter(s => !s.startsWith("rust_"));
    return [`hook.${name}`, used.length && used.every(s => symbols.get(s)?.includes("l")) ? "yes" : "missing"];
}));
const C = bootCinder({ now: () => 1000, pluginEnabled: () => false, fetch: () => true,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", states: { ...states, ...hooks, "hook.dmOrder": hooks["hook.PinDMs"] } }) }, { allowErrors: true });
await bundle(plugins.map(d => `plugins/${d}`), { imports: BOOT_IMPORTS });
const lacks = new Map(JSON.parse(C.hostReady()).map(p => [p.name, p]));
const all = JSON.parse(C.describe());
ok("all the plugins are there", all.length > 120, all.length);
check("no plugin with only a native.cpp keeps its switch where that is missing",
    all.filter(p => hooks[`hook.${p.name}`] === "missing" && !lacks.has(p.name)).map(p => p.name), []);
for (const name of ["CharacterCounter", "PinDMs", "GifPaste", "DisableCallIdle", "NoSystemBadge", "SecretRingToneEnabler", "NoServerEmojis"])
    check(`${name}: does nothing here`, lacks.get(name)?.off, hooks[`hook.${name}`] === "yes" ? undefined : "Does nothing on this version of Discord");
for (const [name, f] of [["QuickReply", "keys"], ["VoiceChatDoubleClick", "channel.click"], ["OpenInApp", "links.hook"], ["LoadingQuotes", "loading.quotes"], ["TypingIndicator", "text.channelRow"], ["SpotifyControls", "slot.account"]])
    ok(`${name}: names ${f}`, states[f] === "yes" || lacks.get(name)?.off.includes(C.host.words(f)), lacks.get(name)?.off);
check("keybinds and opened links have a way in", [states.keys, states["links.hook"], lacks.has("QuickReply")], ["yes", "yes", false]);
ok("OpenInApp: keeps its switch and says which links it doesn't see", lacks.get("OpenInApp").off === "" && lacks.get("OpenInApp").note.includes("xdg-open"), lacks.get("OpenInApp"));
for (const name of ["CustomIdle", "CallTimer", "VolumeBooster", "FakeNitro", "RoleColorEverywhere", "ShowHiddenThings", "AccountPanelServerProfile"])
    ok(`${name}: works in part, keeps its switch`, lacks.get(name) === undefined || lacks.get(name).off === "" && lacks.get(name).note !== "", JSON.stringify(lacks.get(name)));
for (const name of ["Translate", "ClearURLs", "MessageLogger", "SilentTyping", "NoTrack", "Settings", "Updater", "CustomCommands", "ServerListIndicators"])
    check(`${name}: nothing is missing`, [all.some(p => p.name === name), lacks.get(name)?.off || undefined], [true, undefined]);
done();
