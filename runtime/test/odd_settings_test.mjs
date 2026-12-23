// Node test: settings.json values that can't be an option's (another version's, a hand edit, an import). The store gives
// the default, or what the option names in ifUnreadable; the plugins that hide something from others hide it then.
// Run: node runtime/test/odd_settings_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map(), sets = [], lines = [];
// The core keeps an object's keys sorted, so a value comes back in another order than it was saved in.
const sorted = v => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const core = v => JSON.stringify(sorted(v));
const saved = (plugin, values) => { stored.clear(); for (const [k, v] of Object.entries(values)) stored.set(`${plugin}.${k}`, core(v)); };
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, log: (level, text) => lines.push(`${level} ${text}`),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { sets.push(`${p}.${k}`); stored.set(`${p}.${k}`, core(JSON.parse(v))); return true; },
    pluginSettings: p => {
        const all = [...stored].filter(([k]) => k.startsWith(`${p}.`)).map(([k, v]) => [k.slice(p.length + 1), JSON.parse(v)]);
        return all.length ? JSON.stringify(Object.fromEntries(all)) : undefined;
    },
}, { allowErrors: /^Undescribed: can't be described/ });
const [{ default: Ignore }, { default: Toggle }, { default: NoTrack }, S] =
    await bundle(["plugins/ignoreActivities", "plugins/gameActivityToggle", "plugins/noTrack", "@api/Settings"]);
const tried = f => { try { return f(); } catch (e) { return `throws ${e.message}`; } };
const show = v => v === undefined ? "undefined" : JSON.stringify(v);

// ---- the rule, for each kind of option
const { cases } = JSON.parse(fs.readFileSync(new URL("./odd_settings.json", import.meta.url), "utf8"));
cases.forEach((c, i) => {
    const name = `Kind${i}`;
    const settings = S.definePluginSettings({
        o: { type: c.type, description: "", default: "the default", options: c.options?.map(value => ({ label: String(value), value })) },
        safe: { type: c.type, description: "", default: "the default", ifUnreadable: null, options: c.options?.map(value => ({ label: String(value), value })) },
    });
    C.definePlugin({ name, description: "", authors: [], settings });
    for (const v of c.fits) {
        saved(name, { o: v, safe: v });
        check(`type ${c.type}: ${show(v)} is read`, [settings.store.o, settings.store.safe, S.Settings.plugins[name].o], [v, v, v], core);
    }
    for (const v of c.odd) {
        saved(name, { o: v, safe: v });
        check(`type ${c.type}: ${show(v)} is not`, [settings.store.o, settings.store.safe, S.Settings.plugins[name].o], ["the default", null, "the default"]);
        check("... and stays in the file", stored.get(`${name}.o`), core(v));
    }
    saved(name, { o: null, safe: null });
    check(`type ${c.type}: null is as if never set`, [settings.store.o, settings.store.safe], ["the default", "the default"]);
});
saved("Kind0", {});
check("never set: undefined in Settings.plugins, as before", show(S.Settings.plugins.Kind0.o), "undefined");
saved("Elsewhere", { o: "x" });
check("a plugin or a key nobody defined is read as it is", S.Settings.plugins.Elsewhere.o, "x");

// Written by the plugin, as one of its choices is there: read again, it is that choice.
{
    const big = { w: 3, h: 4 }, loop = {};
    loop.loop = loop;
    const settings = S.definePluginSettings({
        size: { type: 4, description: "", options: [{ label: "none", value: null, default: true }, { label: "itself", value: loop }, { label: "big", value: big }] },
    });
    C.definePlugin({ name: "Sizes", description: "", authors: [], settings });
    saved("Sizes", {});
    settings.store.size = big;
    check("the core sorts its keys", stored.get("Sizes.size"), '{"h":4,"w":3}');
    check("an object choice stays chosen", tried(() => settings.store.size), big, core);
    saved("Sizes", { size: { w: 3, h: 5 } });
    check("another object isn't it", show(tried(() => settings.store.size)), "null");
}

// ---- a plugin of the user's own, with choices that JSON has no form for (describe_test.mjs)
{
    const settings = S.definePluginSettings({
        pick: { type: 4, description: "", options: [{ label: "none", value: 0n, default: true }, { label: "one", value: 1n }, { label: "two", value: 2 }] },
        self: { type: 3, description: "", default: true, ifUnreadable: 5n },
    });
    C.definePlugin({ name: "Own", description: "", authors: [], settings });
    const pick = v => { saved("Own", { pick: v }); return tried(() => String(settings.store.pick)); };
    check("a BigInt choice is saved as text, and read", [pick("1"), pick(2)], ["1", "2"]);
    check("one that isn't there is the default", [pick("3"), pick(1)], ["0", "0"]);
}
// One that can't be described (its hooks aren't known): its own settings still take the safe side.
{
    const settings = S.definePluginSettings({ show: { type: 3, description: "", default: true, ifUnreadable: false } });
    C.definePlugin({ name: "Undescribed", description: "", get authors() { throw new Error("no"); }, protects: ["activities"], settings });
    saved("Undescribed", { show: "false" });
    const d = JSON.parse(C.describe()).find(p => p.name === "Undescribed");
    check("undescribed: it keeps its mark, has no options, and hides", [d.protects, d.options, settings.store.show], [true, [], false]);
}

// ---- a native reader gets the same: core/js.cpp hands describe()'s options to the settings (settings_test.cpp, "odd")
const described = name => JSON.parse(C.describe()).find(p => p.name === name).options.filter(o => "ifUnreadable" in o).map(o => [o.key, o.ifUnreadable]);
check("describe() names the safe side", described("GameActivityToggle"), [["showCurrentGame", false], ["showSpotify", false]]);
check("... null too", described("Kind0"), [["safe", null]]);

// ---- migrations move what is saved, whatever it is
saved("Kind0", { old: "false" });
S.migratePluginSetting("Kind0", "old", "o");
check("migratePluginSetting moves the value as it was", stored.get("Kind0.o"), '"false"');
saved("Before", { o: 7, enabled: "yes" });
S.migratePluginSettings("Kind0", "Before");
check("migratePluginSettings too", [stored.get("Kind0.o"), stored.get("Kind0.enabled")], ["7", '"yes"']);

saved("Kind0", { o: "false" });
check("savedValue gives what is saved, or undefined", [S.savedValue("Kind0", "o"), show(S.savedValue("Kind0", "safe"))], ["false", "undefined"]);

// ---- what others see of you
const game = { type: 0, name: "Some Game", application_id: "111" }, exe = { type: 0, name: "Exe Game" };
const song = { type: 2, name: "Spotify" }, status = { type: 4, name: "Custom Status" };
const all = [game, exe, song, status];
const seen = (p, key, activities = all) => {
    const d = key === "IDENTIFY" ? { presence: { activities } } : { activities };
    const r = p.gatewaySend[key](d) ?? d;
    return (key === "IDENTIFY" ? r.presence : r).activities.map(a => a.name);
};
const shows = (label, p, values, want) => {
    saved(p.name, values);
    for (const key of ["IDENTIFY", "PRESENCE_UPDATE"]) check(`${p.name} ${label} ${show(values)} ${key}`, tried(() => seen(p, key)), want);
};
const NO_BOOL = [0, 1, "", "true", "false", "off", [], {}], NO_TEXT = [0, 7, true, false, [], ["111"], {}];

shows("defaults", Toggle, {}, all.map(a => a.name));
for (const v of NO_BOOL) {
    shows("hides", Toggle, { showCurrentGame: v }, ["Spotify", "Custom Status"]);
    shows("hides", Toggle, { showSpotify: v }, ["Some Game", "Exe Game", "Custom Status"]);
}
shows("defaults", Ignore, {}, all.map(a => a.name));
for (const v of NO_BOOL) {
    shows("hides", Ignore, { ignorePlaying: v }, ["Spotify", "Custom Status"]);
    shows("hides", Ignore, { ignoreListening: v }, ["Some Game", "Exe Game", "Custom Status"]);
}
for (const [key, type] of [["ignoreStreaming", 1], ["ignoreWatching", 3], ["ignoreCompeting", 5]]) {
    saved("IgnoreActivities", { [key]: "true" });
    check(`IgnoreActivities ${key}`, tried(() => seen(Ignore, "PRESENCE_UPDATE", [{ type, name: "x" }])), []);
}
for (const v of NO_TEXT) {
    // the names: every activity with one could be on the list
    shows("names", Ignore, { ignoredNames: v }, ["Custom Status"]);
    // the ids: on the blacklist anything with an id could be; on the whitelist nothing is
    shows("blacklist", Ignore, { listMode: 1, idsList: v }, ["Exe Game", "Spotify", "Custom Status"]);
    shows("whitelist", Ignore, { listMode: 0, idsList: v, ignorePlaying: true }, ["Spotify", "Custom Status"]);
    shows("whitelist", Ignore, { listMode: 0, idsList: v }, all.map(a => a.name));
}
for (const v of [2, "0", "1", true, [], {}]) {   // which list it is isn't known: what is on it is hidden
    shows("mode", Ignore, { listMode: v, idsList: "111" }, ["Exe Game", "Spotify", "Custom Status"]);
    shows("mode", Ignore, { listMode: v, idsList: "111", ignorePlaying: true }, ["Spotify", "Custom Status"]);
    shows("mode", Ignore, { listMode: v, idsList: 7 }, ["Exe Game", "Spotify", "Custom Status"]);
    shows("mode", Ignore, { listMode: v }, all.map(a => a.name));
}
for (const v of [0, "", "text", true, {}]) shows("one by one", Ignore, { ignoredActivities: v }, ["Custom Status"]);
shows("one by one", Ignore, { ignoredActivities: [null, 7, "x", {}] }, all.map(a => a.name));

// ---- what Discord's analytics get
const events = [{ type: "launch_game", properties: {} }, { type: "channel_opened", properties: {} }];
const science = values => {
    saved("NoTrack", values);
    return [!!NoTrack.httpBlock["POST /science"]({}), NoTrack.httpRequest["POST /science"].call(NoTrack, { events })?.events.length];
};
check("NoTrack: the default keeps badge events", science({}), [false, 1]);
for (const v of NO_BOOL) {
    check(`NoTrack: allowBadgeTracking ${show(v)} sends none`, science({ allowBadgeTracking: v }), [true, 0]);
    check(`NoTrack: disableAnalytics ${show(v)} still blocks`, science({ disableAnalytics: v }), [false, 1]);
}

// ---- the log names the setting once, never the value
saved("GameActivityToggle", { showCurrentGame: "a private text" });
for (let i = 0; i < 3; i++) void Toggle.settings.store.showCurrentGame;
ok("the log names the setting", lines.filter(l => l.includes("GameActivityToggle") && l.includes("showCurrentGame")).length === 1, lines.filter(l => l.includes("showCurrentGame")).join(" | "));
ok("... and not what was saved", !lines.some(l => l.includes("private text")));
check("reading writes nothing", sets.filter(k => !/^Kind0\.|^Before\.|^Sizes\./.test(k)), []);

done();
