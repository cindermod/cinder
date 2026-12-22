// Node test: RoleColorEverywhere's colours for mentions on a server with 50,000 members. Painting asks for
// them and has a few ms, so it only looks names up. Run: node runtime/test/rolecoloreverywhere_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1_000_000, step = 0;
// Cinder's clock and timers, by hand. Every look at the clock takes `step` ms, so slices end.
const timers = new Map();
let nextTimer = 1, redraws = 0;
const real = { Date: globalThis.Date.now };
Date.now = () => now += step;
function runTimers(limit = 1e6) {
    let runs = 0;
    while (timers.size && runs < limit) {
        const [id, t] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        timers.delete(id); now = Math.max(now, t.at); t.fn(); runs++;
    }
    return runs;
}

const stored = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, requestRedraw: () => { redraws++; },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const [{ default: P }, { GuildMemberStore }] = await bundle(["plugins/roleColorEverywhere/index.ts", "@webpack/common"]);
C.sync();
// (after the start: cinder.js brings timers of its own)
globalThis.setTimeout = (fn, ms = 0) => { timers.set(nextTimer, { fn, at: now + ms }); return nextTimer++; };
globalThis.clearTimeout = id => { timers.delete(id); };
const gateway = (type, d) => { const f = JSON.stringify({ op: 0, t: type, d }), r = C.intercept(type, f); C.flux(type, r && r !== "DROP" ? r : f); };

const N = 50000, id = i => String(1000 + i);
const roles = [{ id: "r1", color: 0xabcdef, position: 1 }, { id: "r2", color: 0x112233, position: 2 }];
gateway("READY", {
    user: { id: "1", username: "me" }, users: Array.from({ length: N }, (_, i) => ({ id: id(i), username: "u" + i })),
    guilds: [{ id: "g1", owner_id: "9", roles, channels: [{ id: "c1", type: 0 }] }, { id: "g2", owner_id: "9", roles, channels: [{ id: "c2", type: 0 }] }],
    merged_members: [Array.from({ length: N }, (_, i) => ({ user_id: id(i), roles: ["r1"] })), [{ user_id: id(5), roles: ["r2"], nick: "five" }]],
});
timers.clear();

const color = name => P.userColor("mention", { name });

// Whether a paint asks for the members at all: the plugin's store, watched.
let copies = 0;
const own = GuildMemberStore.getMemberIds;
GuildMemberStore.getMemberIds = gid => { copies++; return own(gid); };

C.setSelected("c1", "g1");
check("the first paint gets no colour and doesn't wait for one", color("u49999"), undefined);
check("it only asked for the list", timers.size, 1);
for (let i = 0; i < 20; i++) color("u" + i);
check("asking again starts nothing new", timers.size, 1);
check("no paint copied the list of members", copies, 0);

step = 0.05;
const slices = runTimers(3);
check("the list is made in slices: not ready after three", [slices, color("u49999")], [3, undefined]);
runTimers();
check("then the last of 50,000 has its colour", color("u49999"), "#abcdef");
check("and Discord draws once more", redraws, 1);
check("an unknown name has none", color("nobody"), undefined);

// A new list, while the old one is still used.
gateway("GUILD_MEMBER_UPDATE", { guild_id: "g1", user: { id: id(7), username: "u7" }, roles: ["r2"] });
now += 10 * 60 * 1000;
check("the list before stays in use", [color("u7"), color("u49999"), timers.size], ["#abcdef", "#abcdef", 1]);
runTimers(2);
check("also while the new one is half done", [color("u7"), color("u49999")], ["#abcdef", "#abcdef"]);
runTimers();
check("then the changed role shows", color("u7"), "#112233");
check("no second redraw for that", redraws, 1);

// Another server while a list is being made.
now += 10 * 60 * 1000;
color("u1");
runTimers(1);
C.setSelected("c2", "g2");
check("another server: nothing from the one before", color("u1"), undefined);
runTimers();
check("its own names, by nickname", [color("five"), color("u5"), color("u1")], ["#112233", undefined, undefined]);

// To another server and back before its list was begun: this one's stays.
C.setSelected("c1", "g1");
color("u1"); runTimers();
check("back in the first server", color("u1"), "#abcdef");
C.setSelected("c2", "g2");
color("five");
C.setSelected("c1", "g1");
check("there and back at once: the colour is there", color("u1"), "#abcdef");
runTimers();
check("and stays when all timers have run", color("u1"), "#abcdef");

now += 10 * 60 * 1000;
color("u1");
P.stop();
check("switched off: nothing left running", timers.size, 0);
Date.now = real.Date;
done();
