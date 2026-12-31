// Node test: NewGuildSettings, what it asks Discord to save when you join a server.
// Run: node runtime/test/newguildsettings_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1_000_000;
Date.now = () => now;
const stored = new Map(), asked = [];
let enabled = true, held = false, serial = 0;
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled, changesHeld: () => held,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    rest: (_id, method, path, body) => { asked.push([method, path, body && JSON.parse(body)]); return true; },
});
const { default: P } = await bundle("plugins/newGuildSettings/index.tsx", { imports: BOOT_IMPORTS });
C.sync();

const ON = 16384, UNREADS = 2048;
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const entry = (id, flags) => ({ guild_id: id, flags, channel_overrides: [], muted: false });
const invite = "POST /invites/:code", join = "PUT /guilds/:id/members/@me";
function request(path = "/invites/abc", route = invite, tag = String(++serial)) {
    C.http("req:" + route, path, 0, route === join ? "" : "{}", "", tag);
    return (id, status = 200, at = path, via = route) =>
        C.http("res:" + via, at, status, via === join ? "" : JSON.stringify({ guild: { id } }), "", tag);
}
const accept = id => request()(id);
const changes = () => asked.splice(0).map(([, path]) => path);
const defaults = id => [`/users/@me/guilds/${id}/settings`];
const bulk = () => asked.filter(([, path]) => path.endsWith("/guilds/settings"));
const take = () => { const r = bulk(); asked.length = 0; return r; };
const wanted = (id, flags) => [["PATCH", "/users/@me/guilds/settings", { guilds: { [id]: { flags } } }]];

flux("READY", {
    user: { id: "1", username: "me" }, guilds: [{ id: "10", properties: { features: ["COMMUNITY"] } }, { id: "11", properties: { features: ["COMMUNITY"] } }],
    user_guild_settings: { entries: [entry("10", ON | UNREADS), entry("11", 0)] },
});

// ---- the server's menu: the flags are known ------------------------------------------------------
P.applyDefaultSettings("10");
check("the notification settings as before", asked.filter(([, path]) => path === "/users/@me/guilds/10/settings").length, 1);
check("only some channels are shown: Discord's own request, the other flags as they were", take(), wanted("10", UNREADS));

// ---- a server joined again: what is known is from last time -----------------------------------------
accept("10");
flux("GUILD_CREATE", { id: "10", features: ["COMMUNITY"] });
check("joined again: the old flags aren't used", take(), []);
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("... Discord's new ones are", take(), wanted("10", 0));

// ---- a new server: Discord's news about it comes later ----------------------------------------------
accept("20");
check("a new server: nothing asked before Discord says what its flags are", take(), []);
flux("GUILD_CREATE", { id: "20", features: ["COMMUNITY"] });
check("... nor with the server alone", take(), []);
flux("USER_GUILD_SETTINGS_UPDATE", entry("20", ON));
check("... then once", take(), wanted("20", 0));
flux("USER_GUILD_SETTINGS_UPDATE", entry("20", ON));
check("... switched off again by the user: left alone", take(), []);

accept("21");
flux("USER_GUILD_SETTINGS_UPDATE", entry("21", ON));
check("the flags before the server: waits for the server", take(), []);
flux("GUILD_CREATE", { id: "21", features: ["COMMUNITY"] });
check("... then once", take(), wanted("21", 0));

accept("22");
flux("GUILD_CREATE", { id: "22", features: [] });
flux("USER_GUILD_SETTINGS_UPDATE", entry("22", ON));
check("not a community: it shows all channels anyway", take(), []);

accept("11");
now += 60_000;
flux("USER_GUILD_SETTINGS_UPDATE", entry("11", ON));
check("a minute later it is the user's own choice", take(), []);
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("a server that wasn't joined just now: left alone", take(), []);

// ---- another account ---------------------------------------------------------------------------------
const ready = id => flux("READY", {
    user: { id, username: "u" + id }, session_id: "s" + id, guilds: ["10", "11"].map(g => ({ id: g, properties: { features: ["COMMUNITY"] } })),
    user_guild_settings: { entries: [entry("10", ON), entry("11", ON)] },
});
flux("USER_GUILD_SETTINGS_UPDATE", entry("11", 0));
accept("11");   // (its flags don't have the bit yet, so the plugin waits)
take();
ready("2");
flux("USER_GUILD_SETTINGS_UPDATE", entry("11", ON));
flux("GUILD_CREATE", { id: "11", features: ["COMMUNITY"] });
check("joined, then another account within the 10 seconds: its setting stays", asked.length, 0);
asked.length = 0;
ready("1");
flux("USER_GUILD_SETTINGS_UPDATE", entry("11", ON));
check("... also after switching back", asked.length, 0);

const late = request();
ready("2");
late("10");
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("the answer to a join comes after the switch: nothing is saved for the other account", changes(), []);
accept("10");
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("a join of this account: as always", [asked.length > 1, take()], [true, wanted("10", 0)]);

const acrossStop = request();
enabled = false;
C.syncOne("NewGuildSettings");
ready("1");
enabled = true;
C.syncOne("NewGuildSettings");
acrossStop("11");
flux("USER_GUILD_SETTINGS_UPDATE", entry("11", ON));
check("a reply from before stop cannot change either setting for the next login", changes(), []);

for (const oldFirst of [true, false]) {
    ready("1");
    const old = request();
    ready("2");
    const fresh = request();
    if (oldFirst) old("10");
    check("same invite, previous account answers first: leave the current join pending", changes(), []);
    fresh("10");
    check("same invite: the new request works in either order", changes(), defaults("10"));
    if (!oldFirst) old("10");
    fresh("10");
    check("a late or repeated reply cannot spend the current join again", changes(), []);
}

const uncertain = request();
held = true;
uncertain("11");
const notOurs = request();
held = false;
notOurs("11");
check("no changes while accounts are ambiguous at either end", changes(), []);

const sameAccount = request();
ready("2");
sameAccount("11");
check("even the same account has a new login after READY", changes(), []);

accept("11");
changes();
ready("2");
flux("USER_GUILD_SETTINGS_UPDATE", entry("11", ON));
check("old flags cannot apply to a new login of the same account", changes(), []);

const stale = request();
now += 60_001;
stale("10");
check("late success expires even without a new request", changes(), []);
const failed = request();
failed("10", 403);
failed("10");
check("a failure also consumes its request", changes(), []);
request("/invites/abc", invite, "")("10");
C.http("res:" + invite, "/invites/abc", 200, JSON.stringify({ guild: { id: "10" } }), "", "unmatched");
check("missing and unknown correlation IDs never change settings", changes(), []);

const put = "/guilds/11/members/@me";
request(put, join)("11", 204, "/guilds/10/members/@me");
request()("11", 204, put, join);
check("a mismatched guild or route is ignored", changes(), []);
request(put + "?lurker=true", join)("11", 204);
check("only looking at a server does not join it", changes(), []);
const earlier = request(put, join);
ready("1");
request(put, join)("11", 204);
check("discovery accepts a bodyless request and response", changes(), defaults("11"));
earlier("11", 204);
check("an earlier discovery reply cannot change the current account", changes(), []);

const approve = (owner, extra = {}) => flux("GUILD_JOIN_REQUEST_UPDATE", {
    guild_id: "10", request: { user_id: owner }, status: "APPROVED", ...extra
});
approve("2");
approve(undefined);
approve("1", { request: { user_id: "1", status: "PENDING" } });
approve("1", { request: { user_id: "1", guild_id: "11" } });
approve("1", { user_id: "2" });
check("missing or conflicting approval details are ignored", changes(), []);
held = true;
approve("1");
check("approval during an account handoff changes nothing", changes(), []);
held = false;
approve("1");
check("our own approved request still works", changes(), defaults("10"));

request("/invites/12345", "POST /invites/:id")("10");
check("a numeric invite takes the numeric route", changes(), defaults("10"));

const resume = session => C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: session } }));
const resumed = () => flux("RESUMED", {});
resume("s1");
approve("1");
approve("1");
check("approval during a known replay waits for confirmation", changes(), []);
resumed();
check("a replayed approval is applied once to the confirmed login", changes(), defaults("10"));
resumed();
check("a later resume cannot repeat the change", changes(), []);
ready("1");
resume("s1");
approve("2");
approve("1", { request: { guild_id: "11", user_id: "1" } });
resumed();
check("a replay still checks both owners and guild IDs", changes(), []);
resume("s1");
approve("1");
approve("1", { status: "WITHDRAWN" });
resumed();
check("a superseded approval is not applied on resume", changes(), []);
resume("s1");
approve("1");
enabled = false;
C.syncOne("NewGuildSettings");
enabled = true;
C.syncOne("NewGuildSettings");
resumed();
check("stopping clears a deferred approval", changes(), []);
resume("s1");
approve("1");
resume("s1");
resumed();
check("a replacement resume cannot inherit approvals", changes(), []);
resume("s1");
approve("1");
ready("2");
resumed();
check("READY for another account abandons replayed approvals", changes(), []);
ready("1");
resume("unknown");
approve("1");
resumed();
ready("1");
check("an unknown session cannot schedule approvals", changes(), []);
resume("s1");
approve("1");
held = true;
resumed();
held = false;
check("ambiguous confirmation drops deferred approvals", changes(), []);
ready("1");

resume("s1");
approve("1");
flux("GUILD_CREATE", { id: "10", features: ["COMMUNITY"] });
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON | UNREADS));
check("even with the new flags, replay waits for confirmation", changes(), []);
resumed();
check("flags from the replay are enough after confirmation", [asked.length, take()], [2, wanted("10", UNREADS)]);
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("flags from a replay are spent only once", changes(), []);

resume("s1");
approve("1");
flux("GUILD_DELETE", { id: "10", unavailable: false });
resumed();
check("a departure cancels the queued approval", changes(), []);
ready("1");
accept("10");
changes();
flux("GUILD_DELETE", { id: "10" });
flux("GUILD_CREATE", { id: "10", features: ["COMMUNITY"] });
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("a departure also cancels a wait for fresh flags", changes(), []);
resume("s1");
approve("1");
flux("GUILD_DELETE", { id: "10", unavailable: true });
resumed();
check("temporary unavailability does not mean the user left", changes(), defaults("10"));
flux("GUILD_CREATE", { id: "10", features: ["COMMUNITY"] });
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("an available server still gets the new flags", take(), wanted("10", 0));

P.settings.store.showAllChannels = false;
accept("10");
check("setting off: nothing", take(), []);
done();
