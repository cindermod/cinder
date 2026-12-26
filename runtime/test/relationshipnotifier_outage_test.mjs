// RelationshipNotifier: a server that Discord only reports as unavailable (an outage) isn't one you were removed from, and the
// saved list keeps it, so that a real removal is still told later. Made-up names and ids.
// Run: node runtime/test/relationshipnotifier_outage_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const names = { 10: "Lantern", 11: "Moth Library" };
const up = id => ({ id, properties: { name: names[id], icon: null }, channels: [], members: [{ user: { id: "1", username: "me" }, roles: [] }] });
const down = id => ({ id, unavailable: true });
const LEFT = ["You are no longer in the server Moth Library."], REMOVED = ["You were removed from the server Moth Library."];

// One start of Discord. The plugin's saved data goes from one to the next.
const data = {};
async function start() {
    const said = [];
    const C = bootCinder({
        now: () => 1000, pluginEnabled: () => true, appFocused: () => false,
        settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
        dataLoad: () => "{}", notify: (title, body) => said.push(body),
    });
    const [, DataStore] = await bundle(["plugins/relationshipNotifier/index.ts", "@api/DataStore"]);
    for (const [k, v] of Object.entries(data)) await DataStore.set(k, v);
    C.sync();
    const send = async (t, d) => { C.flux(t, JSON.stringify({ op: 0, t, d })); await flush(); return said.splice(0); };
    return {
        send, said: () => said.splice(0),
        ready: (guilds, id = "1") => send("READY", { user: { id, username: "me" }, session_id: "s" + id, relationships: [], guilds, merged_members: guilds.map(g => g.unavailable ? [] : [{ user_id: id, roles: [] }]) }),
        saved: async (id = "1") => {
            const list = await DataStore.get(`relationship-notifier-guilds-${id}`);
            if (list) data[`relationship-notifier-guilds-${id}`] = list;
            return [...list?.values() ?? []].map(g => g.name).sort();
        },
    };
}
const BOTH = ["Lantern", "Moth Library"];

let s = await start();
await s.ready([up("10"), up("11")]);
check("both servers are saved", await s.saved(), BOTH);

s = await start();
check("the open server comes before you are known: no error, nothing told", await s.send("INITIAL_GUILD", up("10")), []);
check("... and the saved list stays", await s.saved(), BOTH);
check("one is down at the start: nothing told", await s.ready([up("10"), down("11")]), []);
check("... and it stays in the list", await s.saved(), BOTH);
check("another event about servers: it still does", [await s.send("GUILD_CREATE", up("10")), await s.saved()], [[], BOTH]);

s = await start();
check("still down at the next start", [await s.ready([up("10"), down("11")]), await s.saved()], [[], BOTH]);
check("it comes back: nothing told", [await s.send("GUILD_CREATE", up("11")), await s.saved()], [[], BOTH]);
check("it goes down while Discord is open", [await s.send("GUILD_DELETE", down("11")), await s.saved()], [[], BOTH]);
check("a reconnect in the outage", [await s.ready([up("10"), down("11")]), await s.saved()], [[], BOTH]);
check("removed in the outage: told", [await s.send("GUILD_DELETE", { id: "11" }), await s.saved()], [REMOVED, ["Lantern"]]);
check("... once", await s.send("GUILD_DELETE", { id: "11" }), []);
await s.send("GUILD_CREATE", up("11"));
await s.saved();

s = await start();
check("down at the start, then removed: told by its name", [await s.ready([up("10"), down("11")]), await s.send("GUILD_DELETE", { id: "11" }), await s.saved()], [[], REMOVED, ["Lantern"]]);
await s.send("GUILD_CREATE", up("11"));
await s.saved();

s = await start();
await s.ready([up("10"), down("11")]);
await s.saved();
s = await start();
check("down at the last start, gone at this one: told", [await s.ready([up("10")]), await s.saved()], [LEFT, ["Lantern"]]);

s = await start();
check("one that was never seen working has no name to save", [await s.ready([up("10"), down("12")]), await s.saved()], [[], ["Lantern"]]);
check("another account: its own list", [await s.ready([down("10")], "2"), await s.saved("2"), await s.saved()], [[], ["Lantern"], ["Lantern"]]);
done();
