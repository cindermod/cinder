// Node test: NewGuildSettings, what it asks Discord to save when you join a server.
// Run: node runtime/test/newguildsettings_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1_000_000;
Date.now = () => now;
const stored = new Map(), asked = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    rest: (_id, method, path, body) => { asked.push([method, path, body && JSON.parse(body)]); return true; },
});
const { default: P } = await bundle("plugins/newGuildSettings/index.tsx", { imports: BOOT_IMPORTS });
C.sync();

const ON = 16384, UNREADS = 2048;
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const entry = (id, flags) => ({ guild_id: id, flags, channel_overrides: [], muted: false });
const accept = id => { C.http("res:POST /invites/:code", "/invites/abc", 200, JSON.stringify({ guild: { id } })); };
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
    user: { id, username: "u" + id }, guilds: ["10", "11"].map(g => ({ id: g, properties: { features: ["COMMUNITY"] } })),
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

const request = path => C.http("req:POST /invites/:code", path, 0, "{}");
request("/invites/abc");
ready("2");
accept("10");
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("the answer to a join comes after the switch: nothing is saved for the other account", asked.length, 0);
request("/invites/abc");
accept("10");
flux("USER_GUILD_SETTINGS_UPDATE", entry("10", ON));
check("a join of this account: as always", [asked.length > 1, take()], [true, wanted("10", 0)]);

P.settings.store.showAllChannels = false;
accept("10");
check("setting off: nothing", take(), []);
done();
