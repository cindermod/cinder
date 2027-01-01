// Node test: ServerListIndicators' part under the Home button. With both counts on, each has its own line: the server list
// is narrow, and side by side the second one was cut off. Run: node runtime/test/serverlistindicators_test.mjs (needs
// tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let now = 1000, mode = 1, held = false;
const C = bootCinder({
    now: () => now, changesHeld: () => held, pluginEnabled: () => true, uiSet: (slot, json) => slots.set(slot, json),
    settingGet: (p, k) => p === "ServerListIndicators" && k === "mode" ? String(mode) : undefined,
});
const [{ UserGuildJoinRequestStore: joins }] = await bundle(["cinder/stores", "plugins/serverListIndicators"], { imports: BOOT_IMPORTS });
C.sync();

const texts = t => t.t === "text" ? t.s.trim() : { [t.dir]: t.c.map(texts) };
const drawn = async m => {
    mode = m;
    C.uiSchedule();
    for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); }
    return JSON.stringify(texts(JSON.parse(slots.get("serverlist-above"))));
};
check("servers and friends: a line for each", /"col":\["0 online","0 servers"\]/.test(await drawn(3)), true);
const boxes = t => t.c ? [t, ...t.c.flatMap(boxes)] : [t];
check("room above and below them", boxes(JSON.parse(slots.get("serverlist-above"))).flatMap(b => b.st?.m ? [b.st.m] : []), [[8, 0, 4, 0]]);
check("the friends only", /\["0 online"\]/.test(await drawn(2)), true);
check("the servers only", /\["0 servers"\]/.test(await drawn(1)), true);

// The list is 72 px wide. Discord's 12 px capitals take up to 7.4 px each, so 11 of them would go on in a second line.
const lines = () => boxes(JSON.parse(slots.get("serverlist-above"))).filter(b => b.t === "text");
const fits = () => lines().every(l => l.st.nowrap === 1 && l.st.clip === 1 && l.s.trim().length * 7.4 * l.st.size / 12 <= 72);
await drawn(3);
check("a short count: Vencord's size, one line", [lines().map(l => l.st.size), fits()], [[12, 12], true]);

const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const request = (guild_id, user_id = "1", status = "PENDING") => ({ guild_id, user_id, status });
const update = d => flux("GUILD_JOIN_REQUEST_UPDATE", d);
const ready = (id, requests) => flux("READY", { user: { id, username: "test" }, guilds: [], session_id: "s" + id, guild_join_requests: requests });
const ids = () => joins.computeGuildIds();

update(request("11"));
check("no signed-in account", ids(), []);
ready("1", [request("10"), request("10"), request("11", "2"), request("12", "1", "APPROVED"), null]);
check("own pending applications once each", ids(), ["10"]);
check("return only the guild id", joins.getRequest("10"), { guildId: "10" });
check("pending applications count in the server list", /"1 servers"/.test(await drawn(1)), true);
update({ guild_id: "10", request: { user_id: "2" }, status: "APPROVED" });
update({ guild_id: "10", request: { user_id: "1", guild_id: "13" }, status: "REJECTED" });
update({ guild_id: "10", user_id: "1", request: { user_id: "2" }, status: "REJECTED" });
update({ guild_id: "10", user_id: "1", status: "WITHDRAWN", request: request("10") });
update({ guild_id: "10", status: "APPROVED" });
update(request("not-an-id"));
check("foreign, incomplete and inconsistent updates have no effect", ids(), ["10"]);
update({ guild_id: "10", request: { user_id: "1" }, status: "APPROVED" });
check("approval removes an application", joins.getRequest("10"), undefined);

flux("GUILD_JOIN_REQUEST_CREATE", { guild_id: "14", request: request("14") });
update(request("14"));
update(request("15"));
check("two pending applications, no duplicates", ids(), ["14", "15"]);
flux("GUILD_CREATE", { id: "14", name: "test" });
update(request("14"));
check("the joined one cannot be counted twice", ids(), ["15"]);
check("one server and one application", /"2 servers"/.test(await drawn(1)), true);
flux("GUILD_DELETE", { id: "14" });
check("leaving does not bring back the application", ids(), ["15"]);
flux("GUILD_JOIN_REQUEST_DELETE", { guild_id: "15", user_id: "2" });
check("somebody else's withdrawal", ids(), ["15"]);
flux("GUILD_JOIN_REQUEST_DELETE", { guild_id: "15", user_id: "1" });
check("own withdrawal", ids(), []);
for (const status of ["REJECTED", "WITHDRAWN"]) {
    update(request("16"));
    update(request("16", "1", status));
    check(status + " clears the request", ids(), []);
}
update(request("17"));
held = true;
update(request("18"));
check("ambiguous account", ids(), []);
held = false;
check("ignored updates stay ignored", ids(), ["17"]);
C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: "s1" } }));
check("unconfirmed resume", ids(), []);
flux("RESUMED", {});
check("resuming the same login", ids(), ["17"]);
C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: "s1" } }));
update(request("17", "1", "WITHDRAWN"));
update(request("18"));
update(request("19", "2"));
check("replayed changes remain hidden while reconnecting", [ids(), joins.getRequest("18")], [[], undefined]);
flux("RESUMED", {});
check("replayed withdrawal and new application", ids(), ["18"]);
C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: "unknown" } }));
update(request("99"));
flux("RESUMED", {});
check("unknown session discards the old list and replayed changes", ids(), []);
ready("1", [request("17")]);
ready("1");
check("a new login without a list does not inherit old requests", ids(), []);
update(request("19"));
ready("1", Array.from({ length: 200 }, (_, i) => request(String(1000 + i))));
check("200 servers: smaller, still one line", [/"200 servers"/.test(await drawn(3)), fits(), lines().every(l => l.st.size >= 9)], [true, true, true]);
ready("2", [request("20"), request("21", "2")]);
check("a different account", ids(), ["21"]);
C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
check("logout", ids(), []);
check("no retained record after logout", joins.getRequest("21"), undefined);
done();
