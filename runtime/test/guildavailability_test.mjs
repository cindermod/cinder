// GuildAvailabilityStore: the servers you are in that Discord can't reach now (an outage), from READY, GUILD_CREATE and
// GUILD_DELETE. Made-up names and ids.
// Run: node runtime/test/guildavailability_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const C = bootCinder({ now: () => 1000 });
const [{ GuildAvailabilityStore, GuildStore }, { findStoreLazy }] = await bundle(["@webpack/common", "@webpack"]);
const down = id => ({ id, unavailable: true });
const up = id => ({ id, properties: { name: `Server ${id}` }, channels: [], members: [{ user: { id: "1" }, roles: [] }] });
const ready = (guilds, id = "1") => C.storeFeed("READY", { user: { id, username: `me${id}` }, session_id: `s${id}`, guilds, merged_members: guilds.map(g => g.unavailable ? [] : [{ user_id: id, roles: [] }]) });
const state = () => [GuildAvailabilityStore.unavailableGuilds, GuildAvailabilityStore.totalUnavailableGuilds, GuildAvailabilityStore.totalGuilds];

check("before READY", state(), [[], 0, 0]);
ok("found by its name", findStoreLazy("GuildAvailabilityStore") === GuildAvailabilityStore);
ready([up("10"), down("11"), up("12")]);
check("READY names one that is down", state(), [["11"], 1, 3]);
check("one by one", ["10", "11", "99"].map(GuildAvailabilityStore.isUnavailable), [false, true, false]);
C.storeFeed("GUILD_UPDATE", { id: "11", name: "Renamed" });
check("a change of its settings doesn't bring it back", state(), [["11"], 1, 3]);
C.storeFeed("GUILD_CREATE", up("11"));
check("it is back", state(), [[], 0, 3]);
C.storeFeed("GUILD_DELETE", down("10"));
check("one goes down", state(), [["10"], 1, 3]);
ok("... and GuildStore keeps it", GuildStore.getGuild("10")?.name === "Server 10");
C.storeFeed("GUILD_DELETE", { id: "10" });
check("you are no longer in it", state(), [[], 0, 2]);
C.storeFeed("GUILD_CREATE", down("13"));
check("a new one that is down already", state(), [["13"], 1, 3]);

C.storeFeed("GUILD_DELETE", down("12"));
ready([up("11"), up("12"), down("13")]);
check("a reconnect: READY says it all again", state(), [["13"], 1, 3]);
ready([up("20")], "2");
check("another account: nothing of the first one's", state(), [[], 0, 1]);
done();
