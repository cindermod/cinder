// Node test: when a presence makes Discord draw again. With many servers somebody's presence changes
// all the time, so only while a plugin shows something at names or messages, and only for real changes.
// Run: node runtime/test/presenceredraw_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

let clock = 1000, redraws = 0, old = [];
const on = new Set();
const C = bootCinder({ now: () => clock, pluginEnabled: name => on.has(name), decorationsChanged: () => { redraws++; }, nameTextOld: id => { old.push(id); } });
const { PresenceStore } = await bundle("cinder/stores");
await bundle({ ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Members", renderMemberListDecorator: () => "x" });
    definePlugin({ name: "Messages", renderMessageDecoration: () => "x" });
    definePlugin({ name: "Names", messageAuthorName: () => "x" });
    definePlugin({ name: "Other", onMessageClick() { }, get messageAuthorName() { globalThis.reads++; return undefined; } });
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
globalThis.reads = 0;
after(() => { for (let i = 0; i < 100; i++) presence(String(1000 + i), "online"); });
check("a presence looks at no plugin: a login brings thousands of them", globalThis.reads, 0);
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
// Discord builds the member's row again for the same news, before those 300 ms are over, and then keeps it: what was
// answered for them before is out of date at once.
const atOnce = fn => { old = []; fn(); return old; };
check("a member's old text goes at once", atOnce(() => presence("7", "dnd")), ["7"]);
check("not for old news", atOnce(() => presence("7", "dnd", { guild_id: "2" })), []);
check("also from the member list", atOnce(() => list("online")), ["7"]);
C.decorationsFactories.clear();
check("nor while nobody shows anything", atOnce(() => presence("7", "idle")), []);
done();
