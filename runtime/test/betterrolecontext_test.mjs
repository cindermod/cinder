// Node test: BetterRoleContext's items in the role menu, and the window with a role's members.
// Run: node runtime/test/betterrolecontext_test.mjs (needs npm ci in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const uiSlots = new Map(), rests = [], opened = [];
let uncertain = false, closing;
let now = 1000, answer = () => [200, "[]", ""];
const C = bootCinder({
    settingGet: (plugin, key) => plugin === "Cinder" && key === "welcomeSeen" ? "true" : undefined,
    changesHeld: () => uncertain, now: () => now, pluginEnabled: () => true, openUrl: url => { opened.push(url); return true; },
    uiSet: (slot, json) => uiSlots.set(slot, json), modalOpen: () => true, imageMarker: src => `[img:${src}]`, modalClose: key => closing ? closing.push(key) : C.modalClosed(key),
    rest: (id, method, url) => {
        if (/^\/(guilds|users\/\d)/.test(url)) rests.push(`${method} ${url}`);   // (Cinder's stores ask for settings of their own)
        const a = answer(url);
        if (a) queueMicrotask(() => globalThis.__cinderRestDone(id, String(a[0]), a[1], a[2]));
        else held.push(a => globalThis.__cinderRestDone(id, String(a[0]), a[1], a[2]));
        return true;
    },
});
const held = [];
const [, { renderAll }] = await bundle(["plugins/betterRoleContext", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();

const settle = async () => { for (let i = 0; i < 40; i++) { await new Promise(r => setImmediate(r)); now += 50; C.tick(); } renderAll(); };   // (people are looked up half a second apart)
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const tree = () => JSON.parse([...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([, v]) => v).pop() ?? "null");
const close = async () => { for (const [k, v] of uiSlots) if (k.startsWith("modal:") && v) C.modalClosed(k.slice(6)); await settle(); };
const rows = () => nodes(tree()).filter(x => x.click && text(x).startsWith("[img:")).map(x => text(x).replace(/^\[img:.*?\]/, "").trim());
const button = label => nodes(tree()).filter(x => x.click && text(x).trim().startsWith(label)).pop();

const G = "100", user = (id, name) => ({ id, username: name, discriminator: "0" });
const initial = {
    user: user("1", "me"), users: [user("2", "ann")],
    guilds: [{ id: G, name: "Home", owner_id: "9", channels: [{ id: "101", type: 0, name: "general" }], roles: [
        { id: G, name: "@everyone", permissions: "0", color: 0, position: 0 },
        { id: "200", name: "Red", permissions: "0", color: 0xff0000, position: 1 },
        { id: "201", name: "Plain", permissions: "0", color: 0, position: 2 },
    ] }],
    merged_members: [[{ user_id: "1", roles: [] }]],
};
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: initial }));
C.flux("GUILD_MEMBER_UPDATE", JSON.stringify({ op: 0, t: "GUILD_MEMBER_UPDATE", d: { guild_id: G, user: user("2", "ann"), nick: "Annie", roles: ["200"] } }));
C.paneChannel("101");

const items = id => JSON.parse(C.navMenu("dev-context", id));
const labels = id => items(id).map(i => i.label);
check("items: a role with a colour", labels("200"), ["Copy Role Color", "View Role Members"]);
check("items: a role without one", labels("201"), ["View Role Members"]);
check("items: not for everyone's role", labels(G), []);

const show = async id => {
    const item = items(id).find(i => i.label === "View Role Members");
    C.menuAction(item.plugin, `dev-context|${item.id}`);
    await settle(); await settle();
};

// Names from the server (nickname), else looked up, one request each; unknown ones say so.
answer = url => url.endsWith("/member-ids") ? [200, JSON.stringify(["2", "3", "4"]), ""]
    : url === "/users/3" ? [200, JSON.stringify({ ...user("3", "bob"), global_name: "Bob" }), ""] : [404, "{}", "HTTP 404"];
await show("200");
check("window: the role, how many, the server", [text(tree()).includes("Red — 3"), text(tree()).includes("Home")], [true, true]);
check("window: the members", rows(), ["Annie", "Bob", "Unknown user"]);
check("window: only unknown names are looked up", rests, ["GET /guilds/100/roles/200/member-ids", "GET /users/3", "GET /users/4"]);
C.uiClick(nodes(tree()).find(x => x.click && text(x).endsWith("]Bob")).click, 0);
check("window: a click opens the profile", opened, ["https://discord.com/users/3"]);
await close();

// Many members: 25 at a time, so at most 25 look-ups before you ask for more.
rests.length = 0;
const many = Array.from({ length: 100 }, (_, i) => String(1000 + i));
answer = url => url.endsWith("/member-ids") ? [200, JSON.stringify(many), ""] : [200, JSON.stringify(user(url.slice(7), `u${url.slice(7)}`)), ""];
await show("201");
for (let i = 0; i < 30; i++) await settle();
check("many: a page, its names, and that there may be more", [rows().length, rests.length, text(tree()).includes("the first 100"), !!button("Show more (75)")], [25, 26, true, true]);
C.uiClick(button("Show more").click, 0);
for (let i = 0; i < 30; i++) await settle();
check("many: the next page", [rows().length, rests.length], [50, 51]);
await close();

// Refused, then tried again.
answer = () => [403, "{}", "HTTP 403"];
await show("201");
check("failed: says so", text(tree()).includes("Couldn't load"), true);
answer = () => [200, "[]", ""];
C.uiClick(button("Retry").click, 0); await settle(); await settle();
check("failed: retry", [text(tree()).includes("Couldn't load"), text(tree()).includes("Nobody has this role")], [false, true]);
await close();

// Closed while the names are looked up: no further requests.
rests.length = 0;
answer = url => url.endsWith("/member-ids") ? [200, JSON.stringify(["5001", "5002", "5003"]), ""] : null;
await show("200");
check("closing: one look-up at a time", rests.length, 2);
await close();
held.shift()([200, JSON.stringify(user("5001", "late")), ""]);
await settle();
check("closing: no more after it", rests.length, 2);

rests.length = 0;
answer = () => [200, JSON.stringify(["2", "invalid"]), ""];
await show("200");
check("invalid list: no lookups or partial results", [!!button("Retry"), rows(), rests.length], [true, [], 1]);
answer = () => [200, JSON.stringify(["2", "2"]), ""];
const retry = button("Retry").click;
C.uiClick(retry, 0);
C.uiClick(retry, 0);
await settle();
check("double retry sends one request", rests.length, 2);
check("a repeated id has one row", rows(), ["Annie"]);
const person = nodes(tree()).find(x => x.click && text(x).endsWith("]Annie")).click;
closing = [];
C.uiClick(button("✕").click, 0);
C.uiClick(person, 0);
check("no profile clicks during native close", [closing.length, opened.length], [1, 1]);
C.modalClosed(closing.shift());
closing = undefined;
await show("200");
const currentPerson = nodes(tree()).find(x => x.click && text(x).endsWith("]Annie")).click;
const pending = items("201").find(i => i.label === "View Role Members");
uncertain = true;
C.uiClick(currentPerson, 0);
C.accountsChanged();
check("uncertain login hides the list and blocks profile clicks", [tree(), opened.length], [null, 1]);
uncertain = false;
C.accountsChanged();
C.menuAction(pending.plugin, "dev-context|" + pending.id);
await settle();
check("the earlier menu cannot reopen", [tree(), rests.length], [null, 3]);

rests.length = 0;
answer = url => url.endsWith("/member-ids") ? null : [200, "[]", ""];
await show("200");
const prior = items("200").find(i => i.label === "View Role Members");
C.http("req:POST /auth/logout", "/auth/logout", 0, "");
check("logout closes the loading window", tree(), null);
C.flux("READY", JSON.stringify({ d: { ...initial, user: user("8", "other") } }));
C.paneChannel("101");
C.menuAction(prior.plugin, "dev-context|" + prior.id);
held.shift()([200, JSON.stringify(["6001"]), ""]);
await settle();
check("same guild, new account: no old menu or delayed lookup", [tree(), rests.length], [null, 1]);
answer = () => [200, "[]", ""];
await show("200");
check("new account can request its own list", text(tree()).includes("Nobody has this role"), true);
C.flux("GUILD_ROLE_DELETE", JSON.stringify({ d: { guild_id: G, role_id: "200" } }));
check("removed role closes the window", tree(), null);

done();
