// Node test: RelationshipNotifier. Removals you make yourself (seen as Phoenix's DELETE requests)
// are not reported; one made by the other side is. Each of yours is remembered by id, so two quick
// removals are both yours, and a request that failed does not hide a real removal much later.
// Run: node runtime/test/relationshipnotifier_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000;
const realNow = Date.now;
Date.now = () => now;
const stored = new Map();
const said = [], bar = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    notify: (title, body) => { said.push(body); return true; },
    toast: text => { said.push(text); return true; },
    appFocused: () => false,
    noticeShow: (id, text, button, colour, account) => !!bar.push([text, account]), noticeClear: () => true,
});
await bundle("plugins/relationshipNotifier/index.ts");
C.sync();

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const users = [{ id: "2", username: "ann" }, { id: "3", username: "bob" }];
flux("READY", { user: { id: "1", username: "me" }, session_id: "s", users, relationships: users.map(u => ({ id: u.id, type: 1, user: u })), guilds: [] });
await flush();
const removeRequest = id => C.http("req:DELETE /users/@me/relationships/:id", `/users/@me/relationships/${id}`, "0", "");
const removed = async id => { said.length = 0; flux("RELATIONSHIP_REMOVE", { id, type: 1 }); await flush(); return said.filter(s => s.includes("removed you")); };

check("removed by them: reported", await removed("2"), ["ann removed you as a friend."]);
flux("RELATIONSHIP_ADD", { id: "2", type: 1, user: users[0] });

removeRequest("2");
removeRequest("3");
check("you remove two quickly: the first is yours", await removed("2"), []);
check("and the second", await removed("3"), []);
flux("RELATIONSHIP_ADD", { id: "2", type: 1, user: users[0] });

removeRequest("2");   // the request failed: no event comes
now += 10 * 60 * 1000;
check("a removal long after a request that failed: reported", await removed("2"), ["ann removed you as a friend."]);

// In the notice bar as well. Somebody else signs in while the name of the one who left is looked up.
stored.set("RelationshipNotifier.notices", "true");
flux("RELATIONSHIP_ADD", { id: "2", type: 1, user: users[0] });
await removed("2");
check("a notice says whose it is", bar.splice(0), [["ann removed you as a friend.", "1"]]);
removeRequest("2");   // no reply before switching accounts
flux("RELATIONSHIP_REMOVE", { id: "3", type: 1 });
flux("READY", { user: { id: "9", username: "other" }, session_id: "t", users, relationships: [{ id: "2", type: 1, user: users[0] }], guilds: [] });
await flush();
check("the account before's isn't shown to the next one", bar.splice(0), []);
await removed("2");
check("the old account's request cannot hide the new one's removal", bar.splice(0), [["ann removed you as a friend.", "9"]]);

Date.now = realNow;
done();
