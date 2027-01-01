// Synthetic servers and native menu actions. Only inspect the data passed to the modal.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const slots = new Map(), opens = [], requests = [], profiles = [];
let held = false;
const C = bootCinder({
    pluginEnabled: p => p === "ServerInfo", now: () => 1000, changesHeld: () => held,
    settingGet: (_, k) => k === "welcomeSeen" ? "true" : undefined,
    uiSet: (slot, json) => slots.set(slot, json), modalOpen: key => { opens.push(key); return true; },
    openUrl: url => { profiles.push(url); return true; },
    imageMarker: (src, w, h) => JSON.stringify([src, w, h]),
    modalClose: key => C.modalClosed(key),
    rest: (id, method, url) => { requests.push([method, url]); return false; },
});
const [{ default: plugin }, { renderAll }] = await bundle(["plugins/serverInfo/index.tsx", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();
ok("ServerInfo started", plugin.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); renderAll(true); };
const text = t => t?.t === "text" ? t.s : (t?.c ?? []).map(text).join("");
const shown = () => text(JSON.parse([...slots].filter(([k, v]) => k.startsWith("modal:") && v).at(-1)?.[1] ?? "null"));
const item = id => JSON.parse(C.navMenu("guild-context", id)).find(i => i.plugin === "ServerInfo");
const use = row => C.menuAction(row.plugin, "guild-context|" + row.id);
const role = id => ({ id, name: "role" + id, position: 0, permissions: "1024" });
const guild = (id, name, roles) => ({ id, name, roles, owner_id: "1", channels: [] });
flux("READY", {
    user: { id: "1", username: "me" },
    users: [
        { id: "2", username: "jules", discriminator: "0" },
        { id: "4", username: "lee", global_name: "Lee", discriminator: "0" },
        { id: "5", username: "max", discriminator: "0" },
    ],
    relationships: [{ id: "2", type: 1 }, { id: "3", type: 1 }, { id: "4", type: 2 }, { id: "5", type: 0, user_ignored: true }],
    merged_members: [
        [{ user_id: "2", roles: [] }, { user_id: "3", roles: [] }],
        [{ user_id: "4", roles: [] }, { user_id: "5", roles: [] }],
    ],
    guilds: [
        guild("10", "Riverside", [role("10"), role("20")]), guild("11", "East", []),
        guild("12", "West", [role("24")]), guild("13", "North", [role("13")]),
        guild("14", "South", [role("14")]), { id: "15" },
        { id: "16", name: "Plains", roles: [role("16")] },
    ],
});
check("unknown server", item("99"), undefined);
check("missing name", item("15"), undefined);
held = true;
check("account transition", item("10"), undefined);
held = false;
const old = item("13");
flux("GUILD_DELETE", { id: "13" });
use(old);
check("left server before clicking", opens.length, 0);
const outage = item("14");
flux("GUILD_DELETE", { id: "14", unavailable: true });
use(outage);
check("server outage after opening menu", [opens.length, item("14")], [0, undefined]);

const stale = item("10");
const row = item("10");
use(stale);
check("rebuilt menu drops the old action", opens.length, 0);
flux("GUILD_UPDATE", { id: "10", name: "Riverbank" });
use(row);
await settle();
ok("uses updated server details", shown().includes("Riverbank") && !shown().includes("Riverside"));
ok("counts roles without everyone", shown().includes("Roles1"));

const nodes = n => [n, ...(n.c ?? []).flatMap(nodes)];
async function selectTab(label) {
    const body = JSON.parse([...slots].filter(([k, v]) => k.startsWith("modal:") && v).at(-1)[1]);
    const tab = nodes(body).find(n => n.click && text(n) === label);
    ok("tab available: " + label, !!tab);
    if (!tab) return;
    C.uiClick(tab.click, 0);
    await settle();
    renderAll(true);
}
await selectTab("Friends");
ok("both loaded and unnamed members have a label", shown().includes("Friends (2)") && shown().includes("jules") && shown().includes("Unknown user"));

const member = name => {
    const body = JSON.parse([...slots].filter(([k, v]) => k.startsWith("modal:") && v).at(-1)[1]);
    return nodes(body).find(n => n.click && text(n).includes(name))?.click;
};
check("the account name appears once without a display name", shown().split("jules").length - 1, 1);
const friend = member("jules");
await settle();
check("a redraw keeps the same profile action", member("jules"), friend);
C.uiClick(friend, 0);
await settle();
check("the current row opens its own profile", profiles.splice(0), ["https://discord.com/users/2"]);
flux("RELATIONSHIP_REMOVE", { id: "2" });
await settle();
ok("the other friend is left", shown().includes("Unknown user") && !shown().includes("jules"));
C.uiClick(friend, 0);
check("a delayed click does not follow a different member", profiles.splice(0), []);
await selectTab("Blocked Users");
ok("empty blocked list has a count", shown().includes("Blocked Users (0)"));
await selectTab("Ignored Users");
ok("both empty lists have a count", shown().includes("Blocked Users (0)") && shown().includes("Ignored Users (0)"));

use(item("11"));
await settle();
ok("no role list", shown().includes("Roles?"));
await selectTab("Ignored Users");
ok("one ignored member", shown().includes("Ignored Users (1)") && shown().includes("max"));
const ignored = member("max");
await selectTab("Blocked Users");
ok("distinct display and account names are both visible", shown().includes("Lee") && shown().includes("lee"));
C.uiClick(ignored, 0);
check("a late profile click cannot switch tabs", profiles.splice(0), []);
C.uiClick(member("lee"), 0);
check("a current click on the new tab still works", profiles.splice(0), ["https://discord.com/users/4"]);
ok("same count in reverse order", shown().includes("Ignored Users (1)") && shown().includes("Blocked Users (1)"));
ok("the selected list has its own member", shown().includes("lee") && !shown().includes("max"));
use(item("12"));
await settle();
ok("partial list keeps all known non-default roles", shown().includes("Roles1"));
use(item("16"));
await settle();
ok("everyone only", shown().includes("Roles0"));
ok("missing owner is unavailable", shown().includes("Couldn't load"));
check("no unnecessary owner lookups", requests, []);

// The same pictures should open at full size without changing whose photo is shown.
const images = () => nodes(JSON.parse([...slots].filter(([k, v]) => k.startsWith("modal:") && v).at(-1)[1]))
    .filter(n => n.st?.fixed === 1 && text(n).startsWith('["https:'));
const image = node => JSON.parse(text(node));
flux("READY", {
    user: { id: "1", username: "me" },
    users: [{ id: "21", username: "owner", avatar: "profile", discriminator: "0" }, { id: "22", username: "legacy", discriminator: "1234" }],
    guilds: [{ ...guild("10", "Center", [role("10")]), banner: "bg", owner_id: "21" }, { ...guild("11", "South", [role("11")]), owner_id: "22" }],
    merged_members: [[{ user_id: "21", roles: [], avatar: "a_server" }], []],
});
use(item("10"));
await settle();
await settle();
const [banner, owner] = images();
const line = nodes(JSON.parse([...slots].filter(([k, v]) => k.startsWith("modal:") && v).at(-1)[1])).find(n => n.dir === "row" && text(n).startsWith("Server Owner") && text(n).includes("Created At"));
check("three details to a row, as in Vencord", [line.c.length, text(line).includes("Joined At"), text(line).includes("Vanity Link")], [3, true, false]);
const avatar = "https://cdn.discordapp.com/guilds/10/users/21/avatars/a_server.webp?size=";
check("server avatar in the overview", image(owner), [avatar + "128&animated=true", 20, 20]);
C.uiClick(owner.click, 0);
await settle();
check("server avatar opens at full size", image(images()[0]), [avatar + "512&animated=true", 512, 512]);
C.modalClosed(opens.pop());
await settle();
C.uiClick(banner.click, 0);
await settle();
check("expanded banner keeps its aspect ratio", image(images()[0]).slice(1), [800, 450]);
C.modalClosed(opens.pop());
await settle();
use(item("11"));
await settle();
await settle();
check("legacy owner default avatar", image(images()[0])[0], "https://cdn.discordapp.com/embed/avatars/4.png");
check("photos use existing data", requests, []);
done();
