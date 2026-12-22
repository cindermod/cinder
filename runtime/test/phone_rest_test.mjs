// rest on a phone: a plugin's own requests to Discord, through Discord's function, with the plugins' normal files.
import { startPhone } from "./phone.mjs";
import { api, isOpen, PATH, SECRET, watch } from "./phone_http.mjs";
import { check, done, ok } from "./harness.mjs";
import { hide, MAKE, mayAsk, SEE } from "../host/routes.mjs";

const start = async (server, options = {}) => {
    const p = await startPhone({ ...options, discord: { ...server.modules, ...options.discord } });
    p.crossed = watch(p);
    // A refusal that a test looks at later isn't an unhandled one.
    p.rest = Object.fromEntries(Object.entries(p.shim("@webpack/common").RestAPI).map(([m, fn]) => [m, o => { const r = fn(o); r.catch(() => { }); return r; }]));
    return p;
};
// Until a request is answered: Discord's promises take a few rounds.
const settled = async (p, promise) => { for (let i = 0; i < 4; i++) { await p.settle(); await isOpen(promise ?? Promise.resolve()); } return promise && !await isOpen(promise) ? promise.then(r => r, e => e) : undefined; };

{   // ---- what a plugin gets ----
    const server = api(({ url }) => url === "/guilds/30" ? { status: 200, body: { id: "30", features: ["A"], token: "SECRET", owner: { access_token: "SECRET", id: "1" } }, headers: { "x-ratelimit-remaining": "1" } } : { status: 204 });
    const p = await start(server);
    check("ready", [p.state("rest"), p.failed], ["yes", []]);
    const r = await settled(p, p.rest.get({ url: "/guilds/30", query: { with_counts: true, a: "b c" } }));
    check("status and data, without sign-in data and headers", [r.ok, r.status, r.body, r.headers], [true, 200, { id: "30", features: ["A"], owner: { id: "1" } }, {}]);
    check("address and query apart, as Discord has them", [server.sent[0].url, server.sent[0].query], ["/guilds/30", "with_counts=true&a=b%20c"]);
    check("nothing else is asked of Discord's function", Object.keys(server.sent[0].options).filter(k => server.sent[0].options[k] !== undefined).sort(), ["failImmediatelyWhenRateLimited", "query", "rejectWithError", "url"]);
    await settled(p, p.rest.post({ url: "https://discord.com/api/v9/channels/1/greet", body: { a: 1 }, headers: { Authorization: "SECRET" } }));
    check("a full address of Discord's API is taken as its path, and a plugin's headers are left out", [server.urls()[1], server.sent[1].body, server.sent[1].options.headers], ["POST /channels/1/greet", { a: 1 }, undefined]);
    ok("no token and no header crosses or is logged", !SECRET.test(p.crossed.join()) && !SECRET.test(p.log.join()) && !p.crossed.join().includes("ratelimit"));
}
{   // ---- refused, failed ----
    let answer = { status: 403, body: { code: 50013, message: "Missing Permissions" } };
    const server = api(() => answer);
    const p = await start(server);
    const e = await settled(p, p.rest.patch({ url: "/guilds/30", body: {} }));
    check("Discord refuses", [e.ok, e.status, e.body.code, e.message], [false, 403, 50013, "PATCH /guilds/30: HTTP 403"]);
    answer = undefined;
    const lost = await settled(p, p.rest.get("/guilds/30"));
    check("no answer", [lost.ok, lost.status, lost.message], [false, 0, "GET /guilds/30: no answer"]);
    ok("Discord's error, with the request in it, stays there", !SECRET.test(p.crossed.join()) && !SECRET.test(JSON.stringify(lost)));
    p.discord.r(PATH);
    const bad = await settled(p, p.rest.post({ url: "/channels/1/messages", body: "not json" }));
    check("a body that isn't JSON", [bad.status, server.sent.length], [0, 2]);
}
{   // ---- only Discord's API, and not all of it ----
    const server = api();
    const p = await start(server);
    const no = async url => { const r = await settled(p, p.rest.post({ url, body: {} })); return r instanceof Error && r.status === 0 && r.message.endsWith("plugins can't ask for this on phones"); };
    const refused = ["//evil.example/x", "/\\evil.example/x", "evil.example/x", "ftp://discord.com/api/v9/channels/1", "/channels/../auth/login", "/channels/./1", "/channels//1", "/channels/1/", "/channels/%2e%2e/auth/login", "/channels%2f..%2fauth", "/channels/1%5c2", "/channels/1%252f2", "/channels/%zz", "/channels/1#x", "/channels/a b", "/%61uth/login", "/channels/1%00",
        "/auth/login", "/auth/sessions", "/auth/mfa/totp", "/users/@me", "/users/%40me", "/users/@me/mfa/totp/enable", "/users/@me/billing/payment-sources", "/users/@me/entitlements", "/users/@me/connections/spotify/1/access-token", "/users/@me/phone", "/users/@me/delete", "/oauth2/authorize", "/oauth2/tokens", "/store/skus/1/purchase", "/channels/1/webhooks", "/applications/1/bot/reset", "/experiments", "/gateway", "/science", "/webhooks/1/x", "/Auth/login", "/guilds/1/PREMIUM", ""];
    const through = [];
    for (const url of refused) if (!await no(url)) through.push(url);
    check("refused", [through, server.sent], [[], []]);
    ok("said once, without the address", p.log.filter(l => l.includes("can't ask for this")).length === 1 && !p.log.some(l => l.includes("evil")));
    // Discord's half checks for itself: as if the runtime's had let one through.
    const link = globalThis.__link, send = link.send;
    link.send = (id, feature, name, args) => send(id, feature, name, args.replace("/channels/1", "/auth/login"));
    const slipped = await settled(p, p.rest.get("/channels/1"));
    link.send = send;
    check("also in Discord's engine", [slipped.status, server.sent], [0, []]);
    check("open ones", ["/channels/1/messages/2/reactions/%F0%9F%98%80/@me", "/channels/1/messages/2/reactions/gift:55", "/invites/premium", "/users/@me/settings-proto/1", "/streams/guild%3A1%3A2%3A3/preview?version=1", "/users/5/profile?guild_id=1"].filter(u => !mayAsk("GET", u)), []);
    check("methods", ["get", "CONNECT", ""].filter(m => mayAsk(m, "/channels/1")), []);
    check("hide", hide({ a: [{ refresh_token: 1, token: 1, TOKEN: 1, session_id: 1, tokens_left: 2, id: 3 }] }), '{"a":[{"tokens_left":2,"id":3}]}');
}
{   // ---- what changes something is closed, unless a plugin in our table needs it ----
    const server = api();
    const p = await start(server, { discord: { "modules/gateway/GatewaySocketDispatcher.tsx": () => ({ default: class { receiveDispatch() { } } }) } });
    const D = p.discord.r("modules/gateway/GatewaySocketDispatcher.tsx").default;
    const receive = async (type, d) => { new D().receiveDispatch(d, type); await p.settle(); };
    check("nothing is one's own before the login", await isOpen(p.rest.del({ url: "/channels/1/messages/100" })) || server.sent.length, 0);
    await receive("READY", { user: { id: "10", username: "me" }, session_id: "x" });
    for (const [id, author] of [["100", "10"], ["101", "20"]]) await receive("MESSAGE_CREATE", { id, channel_id: "1", content: "x", author: { id: author, username: "u" } });
    const names = { POST: "post", PUT: "put", PATCH: "patch", DELETE: "del" };
    const asks = async (method, url, body) => { const n = server.sent.length; await settled(p, p.rest[names[method]]({ url, body })); return server.sent.length > n; };
    for (const [what, method, url, body] of [
        ["deleting a server", "DELETE", "/guilds/1"], ["deleting a server, the older way", "POST", "/guilds/1/delete", {}], ["leaving a server", "DELETE", "/users/@me/guilds/1", { lurking: false }],
        ["giving a server away", "PATCH", "/guilds/1", { owner_id: "2" }], ["giving it away between other fields", "PATCH", "/guilds/1", { features: [], owner_id: "2" }], ["with a body that isn't an object", "PATCH", "/guilds/1", ["owner_id"]], ["changing a server without a body", "PATCH", "/guilds/1"],
        ["deleting a channel or leaving a group", "DELETE", "/channels/1"], ["changing a channel", "PATCH", "/channels/1", { name: "x" }], ["deleting a role", "DELETE", "/guilds/1/roles/2"], ["changing a role", "PATCH", "/guilds/1/roles/2", { permissions: "8" }], ["giving a role", "PUT", "/guilds/1/members/2/roles/3"],
        ["deleting a webhook", "DELETE", "/webhooks/1"], ["making a webhook", "POST", "/channels/1/webhooks", {}], ["deleting an integration", "DELETE", "/guilds/1/integrations/2"],
        ["deleting many messages", "POST", "/channels/1/messages/bulk-delete", { messages: ["100"] }], ["deleting someone else's message", "DELETE", "/channels/1/messages/101"], ["deleting a message nobody has seen", "DELETE", "/channels/1/messages/102"], ["removing all reactions", "DELETE", "/channels/1/messages/100/reactions"],
        ["editing the text of a message", "PATCH", "/channels/1/messages/100", { content: "x" }], ["banning", "PUT", "/guilds/1/bans/2", {}], ["banning many", "POST", "/guilds/1/bulk-ban", { user_ids: [] }], ["kicking", "DELETE", "/guilds/1/members/2"], ["pruning", "POST", "/guilds/1/prune", { days: 1 }], ["a timeout", "PATCH", "/guilds/1/members/2", {}],
        ["removing a friend", "DELETE", "/users/@me/relationships/2"], ["blocking", "PUT", "/users/@me/relationships/2", { type: 2 }], ["sending a friend request", "POST", "/users/@me/relationships", {}], ["accepting an invite", "POST", "/invites/abc", {}], ["deleting an invite", "DELETE", "/invites/abc"], ["joining a server", "PUT", "/guilds/1/members/@me"],
        ["changing the own profile", "PATCH", "/users/@me/profile", {}], ["changing the settings", "PATCH", "/users/@me/settings-proto/1", {}], ["an address nobody listed", "POST", "/channels/1/something-new", {}],
    ]) check(`${what}: closed`, [await asks(method, url, body), mayAsk(method, url, body ? JSON.stringify(body) : "") && !url.includes("/messages/10")], [false, false]);
    check("deleting one's own message", await asks("DELETE", "/channels/1/messages/100"), true);
    for (const [what, method, url, body] of [["pausing invites", "PATCH", "/guilds/1", { features: ["INVITES_DISABLED"] }], ["embeds of a message", "PATCH", "/channels/1/messages/101", { flags: 4 }], ["files of a message", "PATCH", "/channels/1/messages/100", { attachments: [] }],
        ["opening a private chat", "POST", "/users/@me/channels", { recipients: ["2"] }], ["muting a server", "PATCH", "/users/@me/guilds/1/settings", { muted: true }]]) check(`${what}: open`, await asks(method, url, body), true);

    // Every rule names plugins that are in our table, run on phones and really do it.
    const { readFileSync, readdirSync } = await import("node:fs");
    const at = f => new URL(f, import.meta.url), table = JSON.parse(readFileSync(at("../host/plugins.json"), "utf8"));
    const wrong = [], stores = readFileSync(at("../js/cinder/stores.js"), "utf8");
    for (const [route, who] of [...Object.entries(MAKE).map(([r, m]) => [r, m.for]), ...Object.entries(SEE)]) {
        if (!who.length && !(route in SEE && stores.includes(`"${route}"`))) wrong.push(route);   // or only for the stores
        for (const folder of who) if (!table[folder] || ["no", "ask"].includes(table[folder].verdict) || !readdirSync(at("../plugins")).includes(folder)) wrong.push(`${route} ${folder}`);
    }
    for (const [route, who] of Object.entries(SEE)) for (const folder of who) {
        const text = readdirSync(at(`../plugins/${folder}`)).filter(f => /\.tsx?$/.test(f)).map(f => readFileSync(at(`../plugins/${folder}/${f}`), "utf8")).join("");
        if (!text.includes(`"${route}"`) && !(route.includes("/badges/") && text.includes("@api/Badges"))) wrong.push(`${folder} doesn't use ${route}`);
    }
    check("rules without a plugin", wrong, []);
}
{   // ---- rate limits ----
    let limited = true;
    const server = api(() => limited ? { status: 429, body: { message: "You are being rate limited.", retry_after: 2, global: false } } : { status: 200, body: { ok: 1 } });
    const p = await start(server);
    const get = p.rest.get("/guilds/30");
    await settled(p);
    check("asked once, then it waits", [server.sent.length, await isOpen(get)], [1, true]);
    const other = p.rest.get("/guilds/30");
    await settled(p);
    p.tick(1900);
    await settled(p);
    check("the next one for the same address waits too", server.sent.length, 1);
    limited = false;
    p.tick(200);
    const [a, b] = [await settled(p, get), await settled(p, other)];
    check("then both get their answer", [a.status, b.status, server.sent.length], [200, 200, 3]);

    limited = true;
    server.sent.length = 0;
    const post = await settled(p, p.rest.post({ url: "/channels/1/messages", body: { content: "x" } }));
    p.tick(60000);
    await settled(p);
    check("what changes something is never sent again", [post.status, post.body.retry_after, server.sent.length], [429, 2, 1]);
    const again = p.rest.get("/guilds/31");
    await settled(p); p.tick(2100); await settled(p);
    check("reading again only once", [(await settled(p, again)).status, server.sent.length], [429, 3]);

    const all = api(() => ({ status: 429, body: { message: "x", retry_after: 3600, global: true } }));
    const q = await start(all);
    await settled(q, q.rest.get("/guilds/30"));
    const long = await settled(q, q.rest.get("/guilds/99"));
    check("a long limit for everything: nobody asks, and the plugin hears it", [long.status, long.body.retry_after, all.sent.length], [429, 3600, 1]);
}
{   // ---- Discord restarts ----
    let release;
    const server = api(() => new Promise(r => { release = r; }));
    const p = await start(server);
    const lost = p.rest.get("/guilds/30");
    await settled(p);
    const second = api(() => ({ status: 200, body: { from: "new" } }));
    p.discord = p.startDiscord(second.modules);
    const r = await settled(p, lost);
    check("the plugin isn't left waiting", [r.status, r.message], [0, "GET /guilds/30: Discord restarted"]);
    const fresh = p.rest.get("/guilds/30");
    release({ status: 200, body: { from: "old" } });
    check("a late answer of the old one is dropped", (await settled(p, fresh)).body, { from: "new" });
    check("and nothing is asked twice", [server.sent.length, second.sent.length], [1, 1]);
}
{   // ---- plugins' own requests don't go through the plugins ----
    const server = api(() => ({ status: 200, body: [] }));
    const p = await start(server, { plugins: ["silentTyping", "noBlockedMessages"], system: { "gateway.rewrite": {} }, settings: { SilentTyping: { isEnabled: true, showTypingIn: "" } } });
    ok("a message", (await settled(p, p.rest.post({ url: "/channels/1/messages", body: {} })))?.ok);
    await settled(p, p.rest.get({ url: "/channels/1/messages", query: { limit: 50 } }));
    check("as asked", server.urls(), ["POST /channels/1/messages", "GET /channels/1/messages?limit=50"]);
}
{   // ---- real plugins ----
    const server = api(({ method, url }) => url === "/guilds/30" ? { status: 200, body: { id: "30", features: ["COMMUNITY"], approximate_member_count: 5 } } : { status: 200, body: {} });
    const p = await start(server, { plugins: ["newGuildSettings"], system: { "menu.guild": {} } });
    p.C.flux("READY", JSON.stringify({ d: { user: { id: "10", username: "me" } } }));
    p.C.flux("GUILD_JOIN_REQUEST_UPDATE", JSON.stringify({ d: { guild_id: "30", status: "APPROVED", request: { user_id: "10" } } }));
    await settled(p);
    check("NewGuildSettings mutes a server you join", [server.sent[0].method, server.sent[0].url, server.sent[0].body.muted], ["PATCH", "/users/@me/guilds/30/settings", true]);
    check("nothing went wrong", p.log.filter(l => l.startsWith("error")), []);
    const form = new FormData();
    form.append("name", "x");
    const n = server.sent.length, file = await settled(p, p.rest.post({ url: "/guilds/1/stickers", body: form }));
    check("files don't work yet, and say so", [file.message, server.sent.length - n, p.log.filter(l => l.includes("files")).length], ["POST /guilds/1/stickers: files can't be sent on phones yet", 0, 1]);
}
{   // ---- not there ----
    const p = await startPhone({ discord: { "a.tsx": () => ({}) } });
    const r = await p.shim("@webpack/common").RestAPI.get("/guilds/30").catch(e => e);
    check("no request, no waiting", [p.state("rest"), r.message], ["starting", "GET /guilds/30: not supported"]);
}
done();
