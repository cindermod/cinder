// Node test: when a presence makes Discord draw again. With many servers somebody's presence changes
// all the time, so only while a plugin shows something at names or messages, and only for real changes.
// Run: node runtime/test/presenceredraw_test.mjs
import { setTimeout as later } from "node:timers";
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let clock = 1000, redraws = 0, waits;
const on = new Set();
const seen = new Map();
let writable = true;
const answer = (id, value) => later(() => C.settingsDone(id, value), 1);
const C = bootCinder({
    now: () => clock, pluginEnabled: name => on.has(name),
    decorationsChanged: canWait => { redraws++; waits = canWait; },
    settingGet: (name, key) => seen.get(name + "." + key),
    settingSet(name, key, value) {
        if (!writable) return false;
        seen.set(name + "." + key, value);
        return true;
    },
    settingsBackup(id) { answer(id, "before.json"); return true; },
    settingsFlush(id) { answer(id, "1"); return true; },
});
const { PresenceStore } = await bundle("cinder/stores");
await bundle({ ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Members", renderMemberListDecorator: () => "x" });
    definePlugin({ name: "Messages", renderMessageDecoration: () => "x" });
    definePlugin({ name: "Names", messageAuthorName: () => "x" });
    definePlugin({ name: "Other", onMessageClick() { } });
` });
let heard = 0;
PresenceStore.addChangeListener(() => { heard++; });

const presence = (user, status, extra = {}) => C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: {
    guild_id: "1", user: { id: user }, status, activities: [], client_status: status === "offline" ? {} : { desktop: status }, ...extra } }));
// What came of fn, once the 300 ms are over: [asked Discord to draw again, told the listeners]
const after = fn => { redraws = heard = 0; fn(); clock += 1000; C.tick(); return [redraws, heard]; };

check("nobody shows anything: no drawing, but the listeners hear it", after(() => presence("5", "online")), [0, 1]);
on.add("Other"); C.sync();
check("nor for a plugin that shows nothing there", after(() => presence("5", "idle")), [0, 1]);
for (const name of ["Members", "Messages", "Names"]) {
    on.add(name); C.sync();
    check(`${name} is on: drawn again`, after(() => presence("5", name)), [1, 1]);
    check("the same news from another server: nothing", after(() => presence("5", name, { guild_id: "2" })), [0, 0]);
    on.delete(name); C.sync();
    check("off again: no drawing", after(() => presence("5", "online" + name)), [0, 1]);
}
C.memberListDecorators.set("own", { render: () => "x" });
check("a decorator added by hand", after(() => presence("5", "dnd")), [1, 1]);
C.memberListDecorators.clear();
C.decorationsFactories.set("own", () => "x");
check("a message decoration added by hand", after(() => presence("5", "online")), [1, 1]);
check("an idle Discord isn't woken for each of them", waits, true);
check("only the activity changed", after(() => presence("5", "online", { activities: [{ name: "a game", type: 0 }] })), [1, 1]);
check("only the device changed", after(() => presence("5", "online", { activities: [{ name: "a game", type: 0 }], client_status: { mobile: "online" } })), [1, 1]);
check("many at once: drawn once", after(() => { for (let i = 0; i < 50; i++) presence(String(100 + i), "online"); }), [1, 1]);
check("the store has the last one", [PresenceStore.getStatus("5"), PresenceStore.getClientStatus("5"), PresenceStore.getActivities("5")], ["online", { mobile: "online" }, [{ name: "a game", type: 0 }]]);
// A presence that came another way is told with the next presence event, also when that one says the same.
const list = status => C.flux("GUILD_MEMBER_LIST_UPDATE", JSON.stringify({ op: 0, t: "GUILD_MEMBER_LIST_UPDATE", d: { guild_id: "1", ops: [{ op: "SYNC", items: [{ member: {
    user: { id: "7", username: "seven" }, roles: [], presence: { status, activities: [], client_status: { desktop: status } } } }] }] } }));
presence("7", "online"); after(() => { });
check("changed by the member list: not told by itself", after(() => list("idle")), [0, 0]);
check("but with the next event, though that has nothing new", after(() => presence("7", "idle")), [1, 1]);
check("once", after(() => presence("7", "idle")), [0, 0]);
check("your own sessions always count", after(() => C.flux("SESSIONS_REPLACE", JSON.stringify({ op: 0, t: "SESSIONS_REPLACE", d: [] }))), [1, 1]);

// A declarative decorator can change without a presence event. Check both the native
// settings page and writes through the plugin's own settings.
C.decorationsFactories.clear();
const { default: sample } = await bundle({ ts: `
    import definePlugin, { OptionType } from "@utils/types";
    const p = definePlugin({
        name: "SampleRow",
        options: {
            device: { type: OptionType.STRING, default: "mobile" },
            labels: { type: OptionType.CUSTOM, default: { desktop: "desktop" } }
        },
        renderMemberListDecorator() { return p.settings.store.device; },
        renderMessageDecoration() { return "sample"; }
    });
    export default p;
` });
const changes = f => { redraws = 0; waits = null; f(); return [redraws, waits === true]; };
const row = () => C.memberDecoration("1", "5", "0");
const setDevice = v => { seen.set("SampleRow.device", JSON.stringify(v)); C.settingChanged("SampleRow", "device"); };
check("settings while off need no drawing", changes(() => setDevice("mobile")), [0, false]);
on.add("SampleRow");
check("starting with two hooks still draws just once", changes(() => C.sync()), [1, false]);
check("first row", row(), "mobile");
check("a second sync changes no row", changes(() => C.sync()), [0, false]);
check("changing the option on the settings page", changes(() => setDevice("web")), [1, false]);
check("updated row", row(), "web");
check("changing it in the plugin", changes(() => { sample.settings.store.device = "desktop"; }), [1, false]);
check("row after a programmatic change", row(), "desktop");
check("a nested change in a stored object", changes(() => { sample.settings.store.labels.desktop = "new"; }), [1, false]);
check("unknown option", changes(() => C.settingChanged("SampleRow", "missing")), [0, false]);
const [{ Settings }, { applyImport }] = await bundle(["@api/Settings", "cinder/vencordImport"], { imports: BOOT_IMPORTS });
check("writing through Settings.plugins", changes(() => { Settings.plugins.SampleRow.device = "web"; }), [1, false]);
check("value after Settings.plugins", row(), "web");
check("an unrelated setting", changes(() => { Settings.plugins.Other.choice = true; }), [0, false]);
writable = false;
check("failed write", changes(() => Reflect.set(Settings.plugins.SampleRow, "device", "mobile")), [0, false]);
check("failed write leaves the row alone", row(), "web");
const plan = { on: [], off: [], options: ["mobile", "desktop"].map(to => ({ plugin: "SampleRow", key: "device", to })) };
redraws = 0;
check("no redraw after a rejected import", [(await applyImport(plan, false)).ok, redraws], [false, 0]);
writable = true;
redraws = 0;
check("importing into a running plugin redraws only once", [(await applyImport(plan, false)).ok, redraws, row()], [true, 1, "desktop"]);
on.delete("SampleRow");
check("stopping removes the icons", changes(() => C.sync()), [1, false]);
check("empty row", row(), "");
check("no extra change when already off", changes(() => C.sync()), [0, false]);
for (const name of ["Members", "Messages", "Names", "Other"]) {
    on.delete(name);
    C.sync();
    const expected = name === "Other" ? 0 : 1;
    on.add(name);
    check(name + " starts", changes(() => C.sync()), [expected, false]);
    on.delete(name);
    check(name + " stops", changes(() => C.sync()), [expected, false]);
}
done();
