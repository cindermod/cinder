// Native menu data, role order and delayed profile lookups. The transport is a capture only.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const slots = new Map(), stored = new Map(), requests = [], opens = [], notices = [];
const menus = [], copies = [];
let enabled = true, held = false, now = 1000;
const C = bootCinder({
    pluginEnabled: () => enabled, now: () => now, changesHeld: () => held,
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : stored.get(p + "." + k),
    settingSet: (p, k, v) => stored.set(p + "." + k, v),
    copy: text => copies.push(text) > 0, contextMenuOpen: id => menus.push(id) > 0,
    uiSet: (slot, json) => slots.set(slot, json), modalOpen: key => { opens.push(key); return true; },
    modalClose: key => C.modalClosed(key),
    rest: (id, method, url) => { requests.push({ id, method, url }); return true; },
    toast: t => notices.push(t) > 0, notify: (title, body) => notices.push(body),
});
const [{ default: plugin }, { renderAll }, { Timestamp }] = await bundle(["plugins/permissionsViewer/index.tsx", "cinder/ui", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();
ok("PermissionsViewer started", plugin.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); renderAll(true); };
const text = t => t?.t === "text" ? t.s : (t?.c ?? []).map(text).join("");
const modal = () => JSON.parse([...slots].filter(([k, v]) => k.startsWith("modal:") && v).at(-1)?.[1] ?? "null");
const shown = () => text(modal());
const role = (id, position, name) => ({ id, name, position, permissions: "1024" });
const ready = id => flux("READY", {
    user: { id, username: "me" },
    guilds: [{
        id: "10", name: "Riverside", owner_id: "2",
        roles: [role("10", 0, "@everyone"), role("20", 3, "Trail"), role("30", 4, "Pilot"), role("40", 2, "Creek")],
        channels: [{ id: "90", type: 0, name: "notices", permission_overwrites: [
            { id: "60", type: 0, allow: "1024", deny: "0" }, { id: "61", type: 1, allow: "0", deny: "2048" },
        ] }],
    }],
    merged_members: [[{ user_id: "2", roles: ["20", "30"], nick: "Brook" }]],
});
const item = (id, nav = "user-context") => JSON.parse(C.navMenu(nav, id, "10")).find(i => i.plugin === "PermissionsViewer");
const click = (id, nav = "user-context") => C.menuAction("PermissionsViewer", nav + "|" + item(id, nav).id);
ready("1");
const words = t => t?.t === "text" ? [t.s] : (t?.c ?? []).flatMap(words);
const labels = () => words(modal()).filter(s => /^(Trail|Pilot|Creek|@everyone|@owner.*)$/.test(s)).map(s => s.split(" ")[0]);
click("2");
await settle();
check("highest role first by default", labels(), ["Pilot", "Trail", "@everyone", "@owner"]);
plugin.settings.store.permissionsSortOrder = 1;
click("2");
await settle();
check("lowest role first for a member", labels(), ["@everyone", "Trail", "Pilot", "@owner"]);
click("10", "guild-context");
await settle();
check("server order is unchanged", labels(), ["Pilot", "Trail", "Creek", "@everyone"]);
const titles = words(modal()).filter(s => /^[A-Z][a-z]/.test(s));
check("permissions in Discord's own order, as Vencord lists them",
    titles.slice(titles.indexOf("Create Invite")).filter((_, i) => [0, 5, 6, 12, 13, 27, 39, 52].includes(i)),
    ["Create Invite", "Manage Server", "Change Nickname", "View Audit Log", "View Channels", "Add Reactions", "Connect", "Create Events"]);
click("90", "channel-context");
await settle();
ok("unknown overwrites are retained", shown().includes("Unknown Role") && shown().includes("Unknown User"));
const nodes = n => [n, ...(n.c ?? []).flatMap(nodes)];
for (const kind of ["Role", "User"]) {
    const row = nodes(modal()).find(n => n.click && text(n).endsWith("Unknown " + kind));
    ok("unknown " + kind + " row", !!row);
    C.uiClick(row.click, 2);
    const nav = menus.at(-1);
    const copy = JSON.parse(C.navMenu(nav, "", "")).find(i => i.label === "Copy " + kind + " ID");
    C.menuAction("Cinder", nav + "|" + copy.id);
}
check("copy the correct unknown role and member IDs", copies, ["60", "61"]);
check("cached menus need no requests", requests, []);

const lookup = async id => {
    now += 600; // Above the lookup interval. Leave unrelated timers alone.
    click(id);
    await settle();
    const [r] = requests.splice(0, 1);
    check("one profile request for " + id, [r?.method, r?.url, requests.length], ["GET", "/users/" + id + "/profile?guild_id=10", 0]);
    return r.id;
};
const answer = async (id, status = 200) => {
    const body = status === 200 ? { guild_member: { nick: "Dale", roles: ["20", "40"] } } : {};
    C.restDone(id, status, JSON.stringify(body), status === 200 ? "" : "http " + status);
    await settle();
};
let next = 70;
const interrupted = async (label, before, status = 200) => {
    const id = String(next++);
    const r = await lookup(id);
    await before(id);
    const counts = [opens.length, notices.length];
    await answer(r, status);
    check(label, [opens.length, notices.length], counts);
};
const restart = () => { enabled = false; C.sync(); enabled = true; C.sync(); };
await interrupted("a newer guild selection wins", async () => { click("10", "guild-context"); await settle(); });
await interrupted("a restarted plugin drops a late modal", restart);
await interrupted("a restarted plugin drops a late error", restart, 404);
await interrupted("a brief account overlap", () => {
    held = true; C.accountsChanged();
    held = false; C.accountsChanged();
});
await interrupted("a reconnect", () => ready("1"));
await interrupted("another account", () => ready("4"));
await interrupted("a member leaves", id => flux("GUILD_MEMBER_REMOVE", { guild_id: "10", user: { id } }));
await interrupted("server unavailable", () => flux("GUILD_DELETE", { id: "10", unavailable: true }));
ready("4");
await interrupted("server gone", () => flux("GUILD_DELETE", { id: "10" }));
ready("4");

const updated = await lookup("6");
flux("GUILD_MEMBER_UPDATE", { guild_id: "10", user: { id: "6", username: "six" }, nick: "Stone", roles: ["30"] });
await answer(updated);
ok("a newer guild member record wins", shown().includes("Stone Permissions"));
check("uses updated roles", labels(), ["@everyone", "Pilot"]);

const partial = await lookup("7");
flux("GUILD_MEMBER_UPDATE", { guild_id: "10", user: { id: "7" }, nick: "Haze" });
await answer(partial);
ok("nickname-only update keeps its label", shown().includes("Haze Permissions"));
check("partial member keeps profile roles", labels(), ["@everyone", "Creek", "Trail"]);
flux("GUILD_MEMBER_UPDATE", { guild_id: "10", user: { id: "8" }, nick: "Birch" });
const complete = await lookup("8");
flux("GUILD_MEMBER_UPDATE", { guild_id: "10", user: { id: "8" }, roles: [] });
await answer(complete);
check("an explicit empty role list wins", labels(), ["@everyone"]);
click("8");
await settle();
check("empty roles need no second lookup", requests, []);

notices.length = 0;
const uncached = await lookup("3");
await answer(uncached);
ok("current result uses the profile nickname", shown().includes("Dale Permissions"));
check("current profile uses the saved order", labels(), ["@everyone", "Creek", "Trail"]);
await answer(await lookup("5"), 404);
ok("current missing member gives feedback", notices.length === 1 && notices[0].includes("not a member"));
check("all requests handled", requests, []);

// ---- what a permission allows ---------------------------------------------------------------------
const nodesOf = t => [t, ...(t?.c ?? []).flatMap(nodesOf)];
const explains = () => shown().includes("Read messages sent earlier.");
const info = title => nodesOf(modal()).find(n => n.click && n.al === "What " + title + " allows");
click("8");
await settle();
check("explanations start hidden", [explains(), !!info("View Channels"), !!info("Read Message History")], [false, true, true]);
C.uiClick(info("Read Message History").click, 0); await settle();
ok("one click shows it", explains());
C.uiClick(info("View Channels").click, 0); await settle();
check("another one takes its place", [explains(), shown().includes("See channels, except private ones.")], [false, true]);
C.uiClick(info("View Channels").click, 0); await settle();
ok("a second click hides it", !shown().includes("See channels, except private ones."));

// A channel can interleave members and roles. Members with the same display name
// must remain distinguishable, and sorting must keep each row's own permissions.
flux("READY", {
    user: { id: "4", username: "me" },
    users: [
        { id: "61", username: "north", global_name: "Twin", discriminator: "0" },
        { id: "62", username: "south", global_name: "Twin", discriminator: "1234" },
    ],
    guilds: [{
        id: "10", name: "Riverside", owner_id: "2",
        roles: [role("10", 0, "@everyone"), { ...role("20", 3, "Trail"), unicode_emoji: "🌲" },
            role("30", 4, "Pilot"), role("40", 2, "Creek")],
        channels: [{ id: "90", type: 0, name: "notices", permission_overwrites: [
            { id: "20", type: 0, allow: "1024" }, { id: "40", type: 0, deny: "1024" },
            { id: "61", type: 1, allow: "1024" }, { id: "62", type: 1, deny: "1024" },
            { id: "30", type: 0, deny: "1024" },
        ] }],
    }],
});
click("90", "channel-context");
await settle();
const rows = () => nodesOf(modal()).filter(n => n.ptr && /Pilot|Trail|Creek|Twin|north|south/.test(text(n)));
check("members between roles do not break their order", labels(), ["Pilot", "Trail", "Creek"]);
check("members use unique usernames in channel order", rows().slice(3).map(text), ["north", "south#1234"]);
ok("a role with an emoji in place of its icon", rows().some(r => text(r).includes("🌲Trail")));
const marks = [];
for (const row of rows()) {
    C.uiClick(row.click, 0);
    await settle();
    marks.push(shown().includes("✓View Channels") ? "+" : shown().includes("✕View Channels") ? "-" : "?");
}
check("each selected row keeps its own override", marks, ["-", "+", "-", "+", "-"]);
check("no extra profile calls", requests, []);

// ---- a time reads as above Discord's messages
const at = (days, h, m) => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate() - days, h, m); };
const time = (t, compact) => [Timestamp({ timestamp: t, compact }).props.children].flat().join("");
check("times: today, yesterday, compact", [time(at(0, 0, 5)), time(at(1, 22, 8)), time(at(9, 7, 52), true)], ["12:05 AM", "Yesterday at 10:08 PM", "7:52 AM"]);
check("a date has two digits for its year and a comma", time(new Date(2025, 11, 14, 12, 6)), "12/14/25, 12:06 PM");
done();
