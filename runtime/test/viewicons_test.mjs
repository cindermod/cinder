// Node test: ViewIcons. The pictures of a user, a server and a group open from their menus in the
// format and size of the settings, and a profile's "..." menu also has the banners of the profile
// Discord loaded. Run: node runtime/test/viewicons_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), slots = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => slots.set(slot, json), modalOpen: () => true, modalClose() {},
    imageMarker: (src, w, h) => `[${src} ${w}x${h}]`,
});
const { default: Plugin } = await bundle("plugins/viewIcons", { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" }, relationships: [], private_channels: [],
    users: [
        { id: "42", username: "alice", avatar: "aaa" },
        { id: "43", username: "still", avatar_decoration_data: { asset: "a_111", expires_at: 5 } },
        { id: "44", username: "partial", avatar_decoration_data: {} },
        { id: "45", username: "current", avatar_decoration_data: { asset: "a_222", sku_id: "73" } },
        { id: "46", username: "limited", avatar_decoration_data: { asset: "a_333", expires_at: 2000000000 } },
    ],
    guilds: [{ id: "77", name: "Forge", icon: "iii", banner: "bbb", channels: [], members: [{ user: { id: "42", username: "alice", avatar: "aaa" }, avatar: "mmm", roles: [] }] }],
} }));

const menu = (nav, a, b) => JSON.parse(C.navMenu(nav, a, b)).filter(i => i.plugin === "ViewIcons");
const labels = (...a) => menu(...a).map(i => i.label);
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
// Clicks an item and gives what the image window shows: "url WxH".
async function open(nav, label, a, b) {
    slots.clear();
    const item = menu(nav, a, b).find(i => i.label === label);
    if (!item) return `no "${label}"`;
    C.menuAction("ViewIcons", `${nav}|${item.id}`);
    await settle();
    return JSON.stringify([...slots.values()]).match(/\[(https[^\]]*)\]/)?.[1];
}
const profile = (body, status = 200) => C.http("res:GET /users/:id/profile", "/users/42/profile", status, JSON.stringify(body));

check("user menu", labels("user-context", "42", "77"), ["View Avatar", "View Server Avatar"]);
// The two entry points share the same decoration command. Discord can retain an expired object.
for (const nav of ["user-context", "user-profile-actions"]) {
    check(`${nav}: expired decoration`, labels(nav, "43", "77"), ["View Avatar"]);
    check(`${nav}: no decoration picture`, labels(nav, "44", "77"), ["View Avatar"]);
    check(`${nav}: available decoration`, labels(nav, "45", "77"), ["View Avatar", "View Avatar Decoration"]);
}
check("decoration opens the picture, with the selected size", await open("user-context", "View Avatar Decoration", "45", "77"),
    "https://cdn.discordapp.com/media/v1/collectibles-shop/73/animated?size=1024 512x512");

const originalNow = Date.now;
try {
    Date.now = () => 1999999999000;
    const before = menu("user-context", "46", "77").find(i => i.label === "View Avatar Decoration");
    check("temporary decoration is visible before expiry", !!before, true);
    Date.now = () => 2000000001000;
    slots.clear();
    if (before) C.menuAction("ViewIcons", `user-context|${before.id}`);
    await settle();
    check("no viewer after expiry between opening the menu and clicking", slots.size, 0);
    check("the next menu drops the expired command", labels("user-context", "46", "77"), ["View Avatar"]);
} finally {
    Date.now = originalNow;
}

check("server menu", labels("guild-context", "77"), ["View Icon", "View Banner"]);
check("a server's banner keeps its shape", await open("guild-context", "View Banner", "77"),
    "https://cdn.discordapp.com/banners/77/bbb.webp?size=1024 800x450");

check("a profile not loaded yet: no banner", labels("user-profile-actions", "42", "77"), ["View Avatar", "View Server Avatar"]);
profile({ user: { id: "42", banner: "a_ubb" }, guild_member_profile: { guild_id: "77", banner: "gbb" } });
check("a loaded profile: its banners too", labels("user-profile-actions", "42", "77"),
    ["View Avatar", "View Server Avatar", "View Banner", "View Server Banner"]);
check("the user menu stays Vencord's", labels("user-context", "42", "77"), ["View Avatar", "View Server Avatar"]);
check("outside the server: no server banner", labels("user-profile-actions", "42"), ["View Avatar", "View Banner"]);
check("an animated banner", await open("user-profile-actions", "View Banner", "42", "77"),
    "https://cdn.discordapp.com/banners/42/a_ubb.webp?size=1024&animated=true 800x282");
Plugin.settings.store.format = "png";
check("a server banner, in the format chosen", await open("user-profile-actions", "View Server Banner", "42", "77"),
    "https://cdn.discordapp.com/guilds/77/users/42/banners/gbb.png?size=1024 800x282");

profile({ message: "Internal error" }, 500);
profile({ user: { id: "42", banner: null } });
check("banner removed, loaded outside the server: the server's stays", labels("user-profile-actions", "42", "77"),
    ["View Avatar", "View Server Avatar", "View Server Banner"]);
profile({ message: "Unknown User" }, 404);
check("the profile can't be seen any more: no banner", labels("user-profile-actions", "42", "77"), ["View Avatar", "View Server Avatar"]);

const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "me" + id }, relationships: [], private_channels: [], users: [], guilds: [] } }));
profile({ user: { id: "42", banner: "a_ubb" } });
ready("1");
check("reconnected: still there", labels("user-profile-actions", "42").includes("View Banner"), true);
ready("2");
check("another account: gone", labels("user-profile-actions", "42").includes("View Banner"), false);
ready("1");
check("and back: not kept from before", labels("user-profile-actions", "42").includes("View Banner"), false);

// ---- profiles asked for by the account before
const banner = () => labels("user-profile-actions", "42").includes("View Banner");
const ask = () => C.http("req:GET /users/:id/profile", "/users/42/profile", 0, "");
const mine = { user: { id: "42", banner: "a_ubb" } };
profile(mine);
check("loaded", banner(), true);
ready("2"); ready("1");
check("another account and back, nothing opened in between: gone", banner(), false);
ask(); ready("2"); profile(mine);
check("a profile the account before asked for: not kept", banner(), false);
ready("1"); profile(mine);
ask(); ready("2"); ready("3"); ask(); profile(mine); profile(mine);
check("asked for by both, answers in any order: neither is kept", banner(), false);
ready("4"); C.http("req:GET /users/:id/profile", "/users/43/profile", 0, "");
C.http("res:GET /users/:id/profile", "/users/43/profile", 200, JSON.stringify({ user: { id: "43", banner: "a_vcc" } }));
check("its own is", labels("user-profile-actions", "43").includes("View Banner"), true);
ready("5"); C.http("req:GET /users/:id/profile", "/users/43/profile", 0, ""); ready("6");
C.http("res:GET /users/:id/profile", "/users/44/profile", 200, JSON.stringify({ user: { id: "44", banner: "a_vcc" } }));
C.http("res:GET /users/:id/profile", "/users/43/profile", 404, "{}");
check("a late refusal takes nothing away from the others", labels("user-profile-actions", "44").includes("View Banner"), true);
done();
