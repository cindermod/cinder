// Looking somebody up by id goes through one brake for Cinder and all plugins (cinder/lookups.js).
// Run: node runtime/test/lookups_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

// The time is the test's own, so nothing here waits for real. The time of day goes with it.
let now = 1000;
const DAY = 1_800_000_000_000;
Date.now = () => DAY + now;
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
async function pass(ms) {   // lets this much time go by, a quarter of a second at a time at first, long times in one go at the end
    const end = now + ms;
    for (let i = 0; i < 500 && now < end; i++) {
        now = Math.min(now + 250, end);
        C.tick();
        await settle();
    }
    now = end;
    C.tick();
    await settle();
}

const asked = [];
let answer = url => [200, { id: url.split("/")[2], username: "alice" }], open = 0, mostOpen = 0, held = false, saved = "{}";
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    changesHeld: () => held,
    dataLoad: () => saved, dataSave: text => { saved = text; return true; },
    rest: (id, method, url) => {
        if (!url.includes("settings-proto")) asked.push({ url, at: now });   // (Cinder's stores ask for settings of their own)
        mostOpen = Math.max(mostOpen, ++open);
        setImmediate(() => {
            open--;
            const [status, body] = answer(url);
            globalThis.__cinderRestDone(id, String(status), body === undefined ? "" : JSON.stringify(body), status >= 200 && status < 300 ? "" : status ? `HTTP ${status}` : "request failed");
        });
        return true;
    },
});
const { UserUtils, RestAPI } = await bundle({ ts: `export { UserUtils, RestAPI } from "@webpack/common";` }, { imports: BOOT_IMPORTS });
const signIn = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "me" }, users: [], relationships: [], private_channels: [], guilds: [] } }));
const got = p => p.then(r => r?.username ?? r?.status ?? "ok", e => e.paused ? "paused" : e.status);
const count = () => asked.splice(0).map(a => a.url);
const get = (id, rest = "") => RestAPI.get({ url: `/users/${id}${rest}` });

// ---- before the sign-in
let early = got(UserUtils.getUser("10"));
await pass(3000);
check("nobody is asked for before the sign-in", count(), []);
signIn("1");
await pass(1000);
check("... but right after it", [await early, count()], ["alice", ["/users/10"]]);

// ---- one after the other
asked.length = mostOpen = 0;
const many = ["11", "12", "13", "11"].map(id => got(UserUtils.getUser(id)));
await pass(5000);
check("answers for everybody", await Promise.all(many), ["alice", "alice", "alice", "alice"]);
check("one at a time, half a second apart", [mostOpen, asked.slice(1).every((a, i) => a.at - asked[i].at >= 500)], [1, true]);
check("the same person once", count(), ["/users/11", "/users/12", "/users/13"]);
check("remembered, also for RestAPI", [await got(UserUtils.getUser("12")), await got(get("12")), count()], ["alice", 200, []]);
await pass(600_000);
const again = got(UserUtils.getUser("12"));
await pass(1000);
check("asked again after 10 minutes", [await again, count()], ["alice", ["/users/12"]]);

// ---- not there
answer = () => [404, { code: 10013, message: "Unknown User" }];
const nobody = got(UserUtils.getUser("20"));
await pass(1000);
check("nobody has that id", await nobody, 404);
check("remembered too, and nobody waits because of it", [await got(UserUtils.getUser("20")), count()], [404, ["/users/20"]]);

// ---- a refusal stops everybody
answer = () => [403, { code: 40001, message: "Unauthorized" }];
const warned = [], warn = console.warn;
console.warn = (...a) => warned.push(a.join(" "));
const three = ["30", "31", "32"].map(id => got(UserUtils.getUser(id)));
await pass(2000);
check("the first refusal stops those that wait", [await Promise.all(three), count()], [[403, "paused", "paused"], ["/users/30"]]);
check("the log has the numbers and nobody's id", warned, ["Discord refused to look somebody up (HTTP 403, code 40001): nobody is looked up for 60 s"]);
check("profiles wait as well", [await got(get("33", "/profile")), await got(get("33", "/profile?guild_id=5")), count()], ["paused", "paused", []]);
const other = got(RestAPI.get({ url: "/channels/5/messages" })), me = got(RestAPI.get({ url: "/users/@me" }));
await settle();
check("other requests don't", [await other, await me, count()], [403, 403, ["/channels/5/messages", "/users/@me"]]);
check("who was remembered is still there", [await got(UserUtils.getUser("12")), count()], ["alice", []]);

// ---- longer each time
for (const [i, seconds] of [300, 1800, 3600, 3600].entries()) {
    await pass([60, 300, 1800, 3600][i] * 1000);
    const one = got(UserUtils.getUser(`4${i}`));
    await pass(1000);
    check(`refusal ${i + 2}: one question, then ${seconds} s`, [await one, count(), warned.at(-1).includes(`for ${seconds} s`)], [403, [`/users/4${i}`], true]);
}
console.warn = warn;

// ---- kept over a restart
await pass(1000);
check("the pause is on disk, without anybody's id", /"cinder-lookups-pause":"?\{\\*"until\\*":\d{13},\\*"step\\*":\d\}/.test(saved) && !/"(1|3|4)\d"/.test(saved), true);

// ---- an hour without a refusal: from the start
answer = url => [200, { id: url.split("/")[2], username: "alice" }];
await pass(3_600_000 * 2.1);
const fine = got(UserUtils.getUser("50"));
await pass(1000);
check("asks again", await fine, "alice");
answer = () => [403, { code: 40001, message: "Unauthorized" }];
warned.length = 0;
console.warn = (...a) => warned.push(a.join(" "));
const late = got(UserUtils.getUser("51"));
await pass(1000);
console.warn = warn;
check("the shortest pause again", [await late, /for 60 s$/.test(warned[0])], [403, true]);
await pass(60_000);
count();

// ---- a profile that this account may not see is about that person only
answer = url => url === "/users/70/profile" ? [403, { code: 50001, message: "Missing Access" }] : [200, { id: "71", username: "alice" }];
const theirs = got(get("70", "/profile")), next = got(get("71", "/profile")), after = got(UserUtils.getUser("70"));
await pass(2000);
check("Missing Access to one profile: the next ones are asked for", [await theirs, await next, await after, count()], [403, 200, "alice", ["/users/70/profile", "/users/71/profile", "/users/70"]]);
check("... and it is remembered", [await got(get("70", "/profile")), count()], [403, []]);
console.warn = () => { };
for (const [what, url, body] of [["another code", "72/profile", { code: 40001 }], ["no code", "73/profile", undefined], ["the same code without a profile", "74", { code: 50001 }]]) {
    answer = () => [403, body];
    const first = got(get(url)), second = got(get("75", "/profile"));
    await pass(2000);
    check(`${what}: a pause for all`, [await first, await second, count()], [403, "paused", [`/users/${url}`]]);
    await pass(2 * 3_600_000 + 60_000);
}
console.warn = warn;

// ---- no answer (offline, or a rate limit)
answer = () => [0];
const quiet = ["60", "61"].map(id => got(UserUtils.getUser(id)));
await pass(1000);
check("no answer: a short pause", [await Promise.all(quiet), count()], [[0, "paused"], ["/users/60"]]);
await pass(10_000);
answer = url => [200, { id: url.split("/")[2], username: "alice" }];
const back = got(UserUtils.getUser("60"));
await pass(1000);
check("... after which the same person can be asked for", [await back, count()], ["alice", ["/users/60"]]);

// ---- accounts
const across = got(UserUtils.getUser("70"));
signIn("2");
await pass(2000);
check("another account signs in: what waited isn't asked as that one", [await across, count()], [0, []]);
const hers = got(UserUtils.getUser("12"));
await pass(1000);
check("nothing is remembered from the other account", [await hers, count()], ["alice", ["/users/12"]]);
held = true;
const unsure = got(UserUtils.getUser("71"));
await pass(11_000);
check("two accounts: an error after 10 seconds, nothing hangs", [await unsure, count()], [0, []]);
held = false;

// ---- too many
const lots = Array.from({ length: 105 }, (_, i) => got(get(String(1000 + i))));
await pass(120_000);
const all = await Promise.all(lots);
check("at most 100 wait", [all.filter(x => x === 200).length, all.filter(x => x === "paused").length], [100, 5]);
done();
