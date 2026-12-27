// Node test: RoleColorEverywhere's colours for mentions on a server with 50,000 members. Painting asks for
// them and has a few ms, so it only looks names up. Run: node runtime/test/rolecoloreverywhere_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1_000_000, step = 0;
// Cinder's clock and timers, by hand. Every look at the clock takes `step` ms, so slices end.
const timers = new Map();
let nextTimer = 1, redraws = 0;
const opened = [], changed = [];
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
    now: () => now, pluginEnabled: () => true, requestRedraw: () => { redraws++; }, guildOpen: id => { opened.push(id); },
    nameColorsChanged: (guild, user, unknown) => { changed.push(`${guild} ${user} ${unknown}`); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const [{ default: P }, { GuildMemberStore, GuildStore }] = await bundle(["plugins/roleColorEverywhere/index.ts", "@webpack/common"]);
C.sync();
// (after the start: cinder.js brings timers of its own)
globalThis.setTimeout = (fn, ms = 0) => { timers.set(nextTimer, { fn, at: now + ms }); return nextTimer++; };
globalThis.clearTimeout = id => { timers.delete(id); };
const gateway = (type, d) => { const f = JSON.stringify({ op: 0, t: type, d }), r = C.intercept(type, f); C.flux(type, r && r !== "DROP" ? r : f); };

const N = 50000, id = i => String(1000 + i);
const roles = [{ id: "r1", color: 0xabcdef, position: 1, name: "Helpers", hoist: true }, { id: "r2", color: 0x112233, position: 2, name: "Quiet" },
    ...Array.from({ length: 248 }, (_, i) => ({ id: "x" + i, color: 0x445566, position: 3 + i, name: "group " + i, hoist: true }))];
gateway("READY", {
    user: { id: "1", username: "me" }, users: Array.from({ length: N }, (_, i) => ({ id: id(i), username: "u" + i })),
    guilds: [{ id: "g1", owner_id: "9", roles, channels: [{ id: "c1", type: 0 }] }, { id: "g2", owner_id: "9", roles, channels: [{ id: "c2", type: 0 }] }],
    merged_members: [Array.from({ length: N }, (_, i) => ({ user_id: id(i), roles: ["r1"] })), [{ user_id: id(5), roles: ["r2"], nick: "five" }]],
});
timers.clear();

const color = name => P.userColor("mention", { name }), header = name => P.userColor("roleHeader", { name });

// Whether a paint asks for the members at all: the plugin's store, watched.
let copies = 0;
const own = GuildMemberStore.getMemberIds;
GuildMemberStore.getMemberIds = gid => { copies++; return own(gid); };
let roleLists = 0;
const ownRoles = GuildStore.getRoles;
GuildStore.getRoles = gid => { roleLists++; return ownRoles(gid); };

const voice = (user, guild = "g1") => C.userColor("voice", guild, user);
check("a voice channel's names: a coloured role, and the server's own", [voice(id(3)), voice(id(5)), voice(id(5), "g2")], [String(0xabcdef), String(0xabcdef), String(0x112233)]);
check("somebody Cinder hasn't heard of yet: asked again, not kept as no colour", voice("77"), "?");
gateway("GUILD_MEMBER_ADD", { guild_id: "g1", user: { id: "77", username: "late" }, roles: [] });
check("then known, without a colour", voice("77"), "");
// The core hears whose colour may have changed: Discord draws such a name again only when told (Linux).
changed.length = 0;
gateway("GUILD_MEMBER_UPDATE", { guild_id: "g1", user: { id: "77", username: "late" }, roles: ["r1"] });
check("a member's role: that name", [...changed, voice("77")], ["g1 77 false", String(0xabcdef)]);
changed.length = 0;
gateway("GUILD_ROLE_UPDATE", { guild_id: "g1", role: roles[0] });
gateway("GUILD_ROLE_DELETE", { guild_id: "g2", role_id: "none" });
gateway("VOICE_STATE_UPDATE", { guild_id: "g1", user_id: "77", channel_id: "c9", session_id: "s" });
gateway("VOICE_STATE_UPDATE", { guild_id: "g1", user_id: "77", channel_id: null, session_id: "s" });
gateway("VOICE_STATE_UPDATE", { user_id: "77", channel_id: "dm", session_id: "s" });
check("a server's roles, somebody who joined", changed, ["g1  false", "g2  false", "g1 77 true"]);

C.setSelected("c1", "g1");
check("the first paint is told: not known yet, and doesn't wait for it", [color("u49999"), header("Helpers")], [null, null]);
check("the host says so too, so that nobody remembers it as no colour", C.userColor("mention", "", "", "u49999"), "?");
check("it only asked for the list", timers.size, 1);
for (let i = 0; i < 20; i++) color("u" + i);
check("asking again starts nothing new", timers.size, 1);
check("no paint copied the list of members, or went through the roles", [copies, roleLists], [0, 0]);

runTimers(1);
check("group headers have their colours at once, and Discord draws them", [header("Helpers"), header("group 247"), redraws], [0xabcdef, 0x445566, 1]);
check("not a role that isn't shown as a group, nor another text", [header("Quiet"), header("Direct Messages")], [undefined, undefined]);
runTimers(3);
check("the list of members is made in slices: not ready after three, also when the clock stands still", color("u49999"), null);
runTimers();
check("then the last of 50,000 has its colour", [color("u49999"), C.userColor("mention", "", "", "u49999")], ["#abcdef", String(0xabcdef)]);
check("and Discord draws once more", redraws, 2);
check("a mention of a role keeps Discord's colour, as in Vencord", [color("Helpers"), color("Quiet"), C.userColor("mention", "", "", "Quiet")], [undefined, undefined, ""]);
for (let i = 0; i < 300; i++) { header("Helpers"); color("u" + i); }
check("300 more names: still one look at the roles", roleLists, 1);
check("an unknown name has none", color("nobody"), undefined);

// A new list, while the old one is still used.
gateway("GUILD_MEMBER_UPDATE", { guild_id: "g1", user: { id: id(7), username: "u7" }, roles: ["r2"] });
now += 10 * 60 * 1000;
check("the list before stays in use", [color("u7"), color("u49999"), timers.size], ["#abcdef", "#abcdef", 1]);
runTimers(2);
check("also while the new one is half done", [color("u7"), color("u49999")], ["#abcdef", "#abcdef"]);
runTimers();
check("then the changed role shows", color("u7"), "#112233");
check("no second redraw for that", redraws, 2);

// Another server while a list is being made.
now += 10 * 60 * 1000;
color("u1");
runTimers(1);
C.setSelected("c2", "g2");
check("another server: nothing from the one before", color("u1"), null);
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
C.setSelected("c2", "g2");
color("five"); runTimers(1);
C.setSelected("c1", "g1");
check("back after the other's group headers were read: names stay", color("u1"), "#abcdef");
runTimers(1);
check("and this one's headers are read again", [header("Helpers"), header("group 3")], [0xabcdef, 0x445566]);
runTimers();

check("the core knows which server is open, and is told once each time", opened, ["g1", "g2", "g1", "g2", "g1", "g2", "g1"]);

// A slice that fails: nothing of it stays behind, and it is tried again, at first after 5 s.
const paint = () => color("u1");
for (const [what, breaks] of [["throws", () => { GuildMemberStore.getMemberIds = () => { throw new Error("not now"); }; runTimers(1); }], ["is cut off", () => timers.clear()]]) {
    P.stop();
    const working = GuildMemberStore.getMemberIds;
    paint();
    try { breaks(); } catch { }
    GuildMemberStore.getMemberIds = working;
    check(`a slice that ${what}: not known yet, and not asked for again at once`, [paint(), timers.size], [null, 0]);
    now += 5001;
    check("... after 5 s it is", [paint(), timers.size], [null, 1]);
    runTimers();
    check("... and the colour is there", paint(), "#abcdef");
}
P.stop();
GuildMemberStore.getMemberIds = () => { throw new Error("never"); };
let tries = 0;
for (let s = 0; s < 3600; s++) { now += 1000; paint(); if (timers.size) { tries++; try { runTimers(1); } catch { } } }
GuildMemberStore.getMemberIds = own;
ok(`one that always fails is tried ${tries} times in an hour`, tries > 5 && tries < 25);

P.stop();
now += 10 * 60 * 1000;
color("u1");
P.stop();
check("switched off: nothing left running", timers.size, 0);

// The host asks only the plugins that colour names, not all of them for each name.
const looks = {};
const plugin = (name, def) => new Proxy({ name, description: "d", authors: [], ...def }, { get(t, k) { looks[name] = (looks[name] ?? 0) + 1; return t[k]; } });
C.definePlugin(plugin("Without", {}));
C.definePlugin(plugin("With", { userColor: (kind, { name }) => name === "x" ? "#010203" : name === "later" ? null : undefined }));
C.sync();
looks.Without = looks.With = 0;
check("the host: a colour, none, and not known yet", ["x", "y", "later"].map(n => C.userColor("other", "", "", n)), [String(0x010203), "", "?"]);
ok("and a plugin without userColor isn't looked at", looks.Without === 0 && looks.With > 0);
Date.now = real.Date;
done();
