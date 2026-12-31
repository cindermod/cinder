// Node test: InRole, from the role menu, from a message and as a command.
// Run: node runtime/test/inrole_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const slots = new Map(), opened = [], links = [];
let uncertain = false, closing, injected = 0;
const C = bootCinder({
    changesHeld: () => uncertain,
    now: () => 1000, pluginEnabled: () => true, settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
    uiSet: (slot, json) => slots.set(slot, json), modalOpen: key => { opened.push(key); return true; }, modalClose: key => closing ? closing.push(key) : C.modalClosed(key),
    openUrl: url => { links.push(url); return true; }, inject: () => { injected++; return true; },
});
await bundle("plugins/inRole", { imports: BOOT_IMPORTS });
C.sync();

const R1 = "100000000000000001", R2 = "100000000000000002", R3 = "100000000000000003", G = "200000000000000000", CH = "300000000000000000";
const many = Array.from({ length: 230 }, (_, i) => ({ user_id: `5${i}`, roles: [R3] }));
const initial = {
    user: { id: "4", username: "me" }, users: [{ id: "2", username: "zoe", global_name: "Zoë" }, { id: "3", username: "adam" }, ...many.map(m => ({ id: m.user_id, username: "u" + m.user_id }))],
    guilds: [{ id: G, roles: [{ id: G, name: "@everyone" }, { id: R1, name: "Mods" }, { id: R2, name: "Empty" }, { id: R3, name: "Many" }], channels: [{ id: CH, type: 0 }] }],
    merged_members: [[{ user_id: "4", roles: [] }, { user_id: "2", roles: [R1] }, { user_id: "3", roles: [R1], nick: "Boss" }, ...many]],
};
C.flux("READY", JSON.stringify({ d: initial }));
C.paneChannel(CH);

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const tree = () => JSON.parse(slots.get("modal:" + opened.at(-1)) || "null");
const lines = () => nodes(tree()).filter(x => x.t === "text").map(x => x.s);
const names = () => lines().filter(s => s.startsWith("@"));

const role = JSON.parse(C.navMenu("dev-context", R1, G)).filter(x => x.plugin === "InRole");
check("the role menu has the entry", role.map(x => x.label), ["View Members in Role"]);
C.menuAction("InRole", "dev-context|" + role[0].id);
check("the role's members, by the name people see", names(), ["@Boss", "@Zoë"]);
ok("the title says how many", lines().includes("Members of role Mods (2)"), JSON.stringify(lines()));
C.uiClick(nodes(tree()).find(x => x.click && nodes(x).some(y => y.s === "@Zoë")).click, 0);
ok("a click opens the profile", links.some(l => l.includes("/users/2")), JSON.stringify(links));

const menu = JSON.parse(C.messageMenu("InRole", JSON.stringify({ id: "42", channel_id: CH, content: `<@&${R2}> and <@&${R1}> <@&${R2}> <@&999>` }))).add;
check("a message: an entry for each role in it that exists", menu.map(x => x.label), ["View Members in Empty", "View Members in Mods"]);
C.menuAction("InRole", menu[0].id);
ok("nobody: says why", lines().some(s => s.startsWith("Looks like no online cached members")), JSON.stringify(lines()));
check("a message without roles: nothing", JSON.parse(C.messageMenu("InRole", JSON.stringify({ id: "42", channel_id: CH, content: "hi" })) || "{}").add ?? [], []);

const before = opened.length;
check("/inrole", C.runCommand(`/inrole role:<@&${R3}>`, CH), true);
await new Promise(r => setImmediate(r));
check("a big role: 200 names and how many are left", [opened.length - before, names().length, lines().includes("and 30 more")], [1, 200, true]);
C.runCommand("/inrole role:100000000000000009", CH);
await new Promise(r => setImmediate(r));
check("an unknown role opens nothing", opened.length - before, 1);
const roles = id => JSON.parse(C.navMenu("dev-context", id, G)).filter(x => x.plugin === "InRole");
const show = item => C.menuAction("InRole", "dev-context|" + item.id);
const past = roles(R1)[0], next = roles(R2)[0];
const count = opened.length;
show(past);
check("a queued click cannot open another role", opened.length, count);
show(next);
check("the current role opens", opened.length, count + 1);
const msg = id => JSON.parse(C.messageMenu("InRole", JSON.stringify({ id: "77", channel_id: CH, content: "<@&" + id + ">" }))).add[0];
const oldMessage = msg(R2), newMessage = msg(R1);
C.menuAction("InRole", oldMessage.id);
check("the old message cannot open a newer list", opened.length, count + 1);
C.menuAction("InRole", newMessage.id);
const person = nodes(tree()).find(x => x.click && nodes(x).some(y => y.s === "@Boss")).click;
const pending = roles(R2)[0], seen = links.length;
uncertain = true;
C.uiClick(person, 0);
C.accountsChanged();
check("uncertain login closes the list and blocks profile clicks", [tree(), links.length], [null, seen]);
uncertain = false;
C.accountsChanged();
show(pending);
check("an earlier menu stays inactive", opened.length, count + 2);
show(roles(R2)[0]);
C.flux("GUILD_ROLE_DELETE", JSON.stringify({ d: { guild_id: G, role_id: R2 } }));
check("the role was removed", [tree(), roles(R2)], [null, []]);
show(roles(R1)[0]);
const prior = roles(R1)[0];
C.http("req:POST /auth/logout", "/auth/logout", 0, "");
check("logout hides the list before another account arrives", tree(), null);
C.flux("READY", JSON.stringify({ d: { ...initial, user: { id: "100", username: "other" } } }));
C.paneChannel(CH);
show(prior);
check("the old login cannot reopen the list", tree(), null);
show(roles(R1)[0]);
check("the same role is available from a fresh menu", names().length, 2);

// A click already in the queue can arrive before native code confirms the close.
const button = label => nodes(tree()).findLast(x => x.click && nodes(x).some(y => y.s === label))?.click;
const queued = button("@Boss"), beforeClose = links.length;
closing = [];
C.uiClick(button("✕"), 0);
C.uiClick(queued, 0);
check("closing: no queued profile", [closing.length, links.length - beforeClose], [1, 0]);
C.modalClosed(closing.shift());
closing = undefined;
check("closing: the list is gone", tree(), null);

C.flux("READY", JSON.stringify({ d: initial }));
C.paneChannel(CH);
const baseline = injected, openedBefore = opened.length;
show(roles(G)[0]);
check("everyone: include even members with no assigned role", [names().includes("@me"), names().length, lines().includes("and 33 more")], [true, 200, true]);
const loaded = n => lines().includes(`Everyone (${n} loaded)`) && lines().includes("Only members Discord has loaded are listed.");
check("everyone: show the scope without mention markup", [loaded(233), lines().some(s => s.includes("<@") || s.includes("@everyone"))], [true, false]);
const all = msg(G);
check("everyone: a plain menu label", all.label, "View Members in Everyone");
C.menuAction("InRole", all.id);
check("everyone: message opens the same list", [opened.length - openedBefore, loaded(233)], [2, true]);
C.runCommand(`/inrole role:<@&${G}>`, CH);
await new Promise(r => setImmediate(r));
check("everyone: command opens the same list", [opened.length - openedBefore, loaded(233)], [3, true]);
const boss = button("@Boss"), profiles = links.length;
if (boss) C.uiClick(boss, 0);
check("everyone: open the current profile", [links.length - profiles, links.at(-1)?.includes("/users/3")], [1, true]);
C.flux("GUILD_MEMBER_REMOVE", JSON.stringify({ d: { guild_id: G, user: { id: "3" } } }));
if (boss) C.uiClick(boss, 0);
check("everyone: keep the snapshot but block a departed member", [names().includes("@Boss"), links.length - profiles], [true, 1]);
show(roles(G)[0]);
check("everyone: refresh on reopen", [loaded(232), names().includes("@Boss"), lines().includes("and 32 more")], [true, false, true]);
check("everyone: no messages", injected, baseline);
done();
