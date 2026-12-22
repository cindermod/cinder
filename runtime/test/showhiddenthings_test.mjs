// Node test: ShowHiddenThings. The server menu says when invites are paused, also to people who
// can't manage the server.
// Run: node runtime/test/showhiddenthings_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin } = await bundle("plugins/showHiddenThings", { imports: BOOT_IMPORTS });
C.sync();

const soon = new Date(Date.now() + 3600e3).toISOString(), past = new Date(Date.now() - 3600e3).toISOString();
const guild = (id, extra) => ({ id, name: "server " + id, owner_id: "9", channels: [], members: [], roles: [{ id, permissions: "0" }], ...extra });
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, users: [], relationships: [], private_channels: [], guilds: [
    guild("50", { features: ["COMMUNITY"] }),
    guild("51", { features: ["INVITES_DISABLED"] }),
    guild("52", { features: [], incidents_data: { invites_disabled_until: soon } }),
    guild("53", { features: [], incidents_data: { invites_disabled_until: past } }),
    guild("54", { features: [], incidents_data: null }),
] } }));

const rows = id => JSON.parse(C.navMenu("guild-context", id)).filter(i => i.plugin === "ShowHiddenThings").map(i => [i.label, i.disabled]);
const paused = [["Invites Paused", true]];
check("invites open: no row", rows("50"), []);
check("paused until turned on again, no permission there: a greyed out row", rows("51"), paused);
check("paused for some hours", rows("52"), paused);
check("those hours are over", rows("53"), []);
check("no incident data", rows("54"), []);

const updated = features => C.flux("GUILD_UPDATE", JSON.stringify({ op: 0, t: "GUILD_UPDATE", d: { id: "51", name: "server 51", features } }));
updated([]);
check("invites on again: the row goes", rows("51"), []);
updated(["INVITES_DISABLED"]);
Plugin.settings.store.showInvitesPaused = false;
check("setting off", rows("51"), []);
done();
