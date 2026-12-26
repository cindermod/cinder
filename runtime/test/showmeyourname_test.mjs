// Node test: ShowMeYourName's names above messages, in every mode, with Discord's own name of now as the nickname.
// Run: node runtime/test/showmeyourname_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({ pluginEnabled: n => n === "ShowMeYourName",
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v) });
const { default: Plugin } = await bundle("plugins/showMeYourName/index.ts");
C.sync();
const set = (key, value) => { Plugin.settings.store[key] = value; };
const alice = { id: "2", username: "alice", global_name: "Alice" };
// "": Discord's name stays
const ask = (shown, more = {}) => C.messageAuthorName(JSON.stringify({ id: "90", channel_id: "50", guild_id: "10", author: alice, ...more }), shown);
const modes = (...a) => ["user-nick", "nick-user", "user", "nick"].map(m => (set("mode", m), ask(...a)));

check("a display name that is the user name in other letters", modes("Alice"), ["", "", "alice", ""]);
check("another display name", modes("Al", { author: { ...alice, global_name: "Al" } }), ["alice (Al)", "Al (alice)", "alice", ""]);
check("a nickname", modes("Al"), ["alice (Al)", "Al (alice)", "alice", ""]);
set("displayNames", true);
check("display names instead of user names", modes("Al"), ["Alice (Al)", "Al (Alice)", "Alice", ""]);
set("displayNames", false);
set("mode", "nick-user");
check("a message holds the nickname of when it was sent: Discord's name counts", ask("Al", { member: { nick: "Allie" } }), "Al (alice)");
check("the nickname is gone since", ask("Alice", { member: { nick: "Allie" } }), "");
check("webhooks and bots keep their names", [ask("Al", { webhook_id: "7" }), ask("Al", { author: { ...alice, bot: true } })], ["", ""]);
done();
