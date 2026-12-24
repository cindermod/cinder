// Node test: which painted texts the native side asks about (js/cinder.js userColorTexts, read by
// ui/role_colors.cpp once a second), with RoleColorEverywhere on the real cinder.js and stores.
// Run: node runtime/test/rolecolors_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /roleHeaderNames: Error/ });   // the check that throws
const { default: Colors } = await bundle("plugins/roleColorEverywhere");
C.sync();
const timers = [];
globalThis.setTimeout = fn => timers.push(fn);
globalThis.clearTimeout = () => {};
const wanted = () => { const s = C.userColorTexts(); return s && JSON.parse(s); };
check("no server open: no headers", wanted(), { headers: [] });

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" }, users: [],
    guilds: [{ id: "g1", owner_id: "9", channels: [{ id: "c1", type: 0 }], roles: [
        { id: "g1", permissions: "3072" }, { id: "r1", name: "Mods", hoist: true, color: 0xabcdef, position: 1 },
        { id: "r2", name: "Plain", hoist: true, color: 0, position: 2 }, { id: "r3", name: "Hidden", color: 0x123456, position: 3 }] }],
    merged_members: [[]], relationships: [],
} }));
timers.length = 0;
C.setSelected("c1", "g1");
check("hoisted roles with a colour", wanted(), { headers: ["Mods"] });
// By hand, outside of painting: the plugin makes its lists in a timer, and says "?", not known yet, until then.
check("which it colours: not before its list is made", C.userColor("roleHeader", "", "", "Mods"), "?");
while (timers.length) timers.shift()();
check("then it has the colour", C.userColor("roleHeader", "", "", "Mods"), String(0xabcdef));
stored.set("RoleColorEverywhere.memberList", false);
check("none with that setting off", wanted(), { headers: [] });
stored.delete("RoleColorEverywhere.memberList");

const names = Colors.roleHeaderNames;
Colors.roleHeaderNames = undefined;
check("a plugin that does not say which: every text is asked about", wanted(), { headers: null });
Colors.roleHeaderNames = () => { throw new Error("test"); };
check("one that throws asks about none", wanted(), { headers: [] });
Colors.roleHeaderNames = names;
Colors.started = false;
check("no plugin colours names: nothing is asked", wanted(), "");
done();
