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
let slow = 0, answer = url => [200, { id: url.split("/")[2], username: "alice" }], open = 0, mostOpen = 0, held = false, saved = "{}";
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    changesHeld: () => held,
    dataLoad: () => saved, dataSave: text => { saved = text; return true; },
    rest: (id, method, url) => {
        if (!url.includes("settings-proto")) asked.push({ url, at: now });   // (Cinder's stores ask for settings of their own)
        mostOpen = Math.max(mostOpen, ++open);
        const reply = answer(url), at = now + slow;
        const send = () => {
            if (now < at) return void setImmediate(send);
            open--;
            const [status, body] = reply;
            globalThis.__cinderRestDone(id, String(status), body === undefined ? "" : JSON.stringify(body), status >= 200 && status < 300 ? "" : status ? `HTTP ${status}` : "request failed");
        };
        setImmediate(send);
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

// ---- certainty changes during the gap or while the request is in flight
const spaced = [got(get("14")), got(get("15", "/profile"))];
await settle();
check("the first request starts the gap", count(), ["/users/14"]);
held = true;
await pass(1000);
check("sign-in became uncertain during the gap", count(), []);
held = false;
await pass(1000);
check("resume only for the same confirmed account", [await Promise.all(spaced), count()], [[200, 200], ["/users/15/profile"]]);
slow = 1500;
const uncertain = got(get("16", "/profile"));
await pass(500);
held = true;
await pass(2000);
check("a reply while uncertain is discarded", [await uncertain, count()], [0, ["/users/16/profile"]]);
held = false;
slow = 0;
const confirmed = got(get("16", "/profile"));
await pass(1000);
check("the discarded reply was not cached", [await confirmed, count()], [200, ["/users/16/profile"]]);

const cached = got(get("16", "/profile"));
held = true;
check("do not hand out a cached profile while uncertain", [await cached, count()], [0, []]);
held = false;
check("the original account can still use its copy", [await got(get("16", "/profile")), count()], [200, []]);
slow = 1500;
answer = () => [403, { code: 50001, message: "Missing Access" }];
const denied = get("17", "/profile").then(() => null, e => e);
await pass(500);
held = true;
await pass(2000);
const hidden = await denied;
check("no error body or automatic retry when sign-in became uncertain", [hidden?.status, hidden?.body, hidden?.paused, count()], [0, undefined, true, ["/users/17/profile"]]);
held = false;
slow = 0;
answer = () => [200, {}];
const allowed = got(get("17", "/profile"));
await pass(1000);
check("an uncertain refusal was not cached", [await allowed, count()], [200, ["/users/17/profile"]]);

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
const heldQueue = Array.from({ length: 100 }, (_, i) => got(get(String(2000 + i))));
const heldOverflow = get("2100").then(() => null, error => [error.paused, error.transient]);
check("a refusal takes precedence over local queue pressure", await heldOverflow, [true, false]);
check("the held queue sends nothing", [(await Promise.all(heldQueue)).every(x => x === "paused"), count()], [true, []]);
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
check("the pause is on disk, without anybody's id", /"cinder-lookups-pause":"?\{\\*"until\\*":\d{13},\\*"step\\*":\d,\\*"status\\*":403\}/.test(saved) && !/"(1|3|4)\d"/.test(saved), true);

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

// ---- a person's click during the pause: one try for somebody who wasn't refused in it
const click = id => got(RestAPI.get({ url: `/users/${id}/profile`, clicked: true }));
console.warn = () => { };
const background = got(UserUtils.getUser("52"));
await pass(1000);
check("the background is refused", [await background, count()], [403, ["/users/52"]]);
answer = url => [200, { id: url.split("/")[2], username: "alice" }];
const clicked = click("53");
await pass(1000);
check("a click on somebody else still works", [await clicked, count()], [200, ["/users/53/profile"]]);
const samePerson = click("52"), plugin = got(get("54", "/profile"));
await pass(1000);
check("not for who was refused, and not without a click", [await samePerson, await plugin, count()], ["paused", "paused", []]);
answer = () => [403, { code: 40001, message: "Unauthorized" }];
const no1 = click("55");
await pass(1000);
check("a refused click", [await no1, count()], [403, ["/users/55/profile"]]);
await pass(200_000);
const no2 = click("55"), no3 = got(RestAPI.get({ url: "/users/55", clicked: true })), no4 = click("52");
await pass(1000);
check("... gets no second try, nor does who was refused before", [await no2, await no3, await no4, count()], [403, "paused", "paused", []]);
await pass(2 * 3_600_000);
answer = () => [429, { retry_after: 100 }];
const limited = got(get("56", "/profile"));
await pass(1000);
const tooMany = click("57");
await pass(1000);
check("too many requests: a click waits as well", [await limited, await tooMany, count()], [429, "paused", ["/users/56/profile"]]);
await pass(2 * 3_600_000);
answer = () => [0];
const offline = got(get("58", "/profile"));
await pass(1000);
const cut = click("59");
await pass(1000);
check("no answer: a click waits as well", [await offline, await cut, count()], [0, "paused", ["/users/58/profile"]]);
await pass(60_000);
console.warn = warn;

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

// ---- the 10 seconds count from when somebody asks, not from their turn
signIn("2");
await pass(1000);
held = true;
const five = ["80", "81", "82", "83", "84"].map(id => got(UserUtils.getUser(id)));
let rejected = 0;
for (const p of five) p.then(() => rejected++);
await pass(9000);
const early9 = rejected;
await pass(2000);
check("five while it isn't sure who is signed in: all rejected after 10 seconds", [early9, rejected, count()], [0, 5, []]);
held = false;
await pass(1000);
slow = 15_000;
const first = got(UserUtils.getUser("85")), behind = got(UserUtils.getUser("86"));
await pass(500);
slow = 0;
await pass(20_000);
check("behind a slow answer, but it is sure who is signed in: asked for", [await first, await behind, count()], ["alice", "alice", ["/users/85", "/users/86"]]);
slow = 15_000;
const first2 = got(UserUtils.getUser("87")), behind2 = got(UserUtils.getUser("88"));
await pass(500);
slow = 0;
held = true;
await pass(16_000);
check("... and if it isn't: rejected when the line gets there", [await behind2, count()], [0, ["/users/87"]]);
held = false;
await first2;
await pass(1000);

// ---- everybody gets a copy
answer = url => [200, { id: url.split("/")[2], username: "alice", tags: ["a"] }];
const pair = [get("90"), get("90")];
await pass(1000);
const [one, two] = await Promise.all(pair);
one.body.username = "changed";
one.body.tags.push("b");
two.status = 1;
const three3 = await get("90");
check("what one caller changes, the others don't get", [two.body, three3.body, three3.status, three3.ok, JSON.parse(three3.text).username, count()],
    [{ id: "90", username: "alice", tags: ["a"] }, { id: "90", username: "alice", tags: ["a"] }, 200, true, "alice", ["/users/90"]]);
answer = () => [404, { code: 10013, message: "Unknown User" }];
const error = p => p.then(() => null, e => e);
const failed = error(get("91"));
await pass(1000);
const bad = await failed;
bad.body.code = 0;
bad.status = 1;
const bad2 = await error(get("91"));
check("... nor in an error", [bad2 instanceof Error, bad2.ok, bad2.status, bad2.body, bad2.message === bad.message, count()], [true, false, 404, { code: 10013, message: "Unknown User" }, true, ["/users/91"]]);

// ---- another account signs in while an answer is on its way
let account = 2;
const during = async (id, reply) => {
    answer = () => reply;
    slow = 3000;
    const p = error(get(id, "/profile"));
    await pass(1000);
    signIn(String(++account));
    await pass(3000);
    slow = 0;
    const e = await p;
    answer = url => [200, { id: url.split("/")[2], username: "alice" }];
    const next = got(get("99"));
    await pass(1500);
    return [e?.status, e?.body, /another account/.test(e?.message ?? ""), await next];
};
check("its profile isn't given out", await during("92", [200, { mutual_guilds: [{ id: "5" }] }]), [0, undefined, true, 200]);
console.warn = () => { };
check("the old account was signed out: no pause for the new one", await during("93", [401, { code: 0, message: "401" }]), [0, undefined, true, 200]);
check("refused: a pause all the same", await during("94", [403, { code: 40001 }]), [0, undefined, true, "paused"]);
await pass(3 * 3_600_000);
check("too many requests: the same", await during("95", [429, { retry_after: 1 }]), [0, undefined, true, "paused"]);
console.warn = warn;
await pass(3 * 3_600_000);
count();
answer = url => [200, { id: url.split("/")[2], username: "alice" }];

// ---- too many
const lots = Array.from({ length: 105 }, (_, i) => got(get(String(1000 + i))));
const overflow = get("1105").then(() => null, error => [error.paused, error.transient]);
check("a full local queue is temporary", await overflow, [true, true]);
await pass(120_000);
const all = await Promise.all(lots);
check("at most 100 wait", [all.filter(x => x === 200).length, all.filter(x => x === "paused").length], [100, 5]);

// ---- the kept pause can't be read: a few seconds, then without it (a new start, so this is last)
const { lookup } = await bundle({ ts: `export { lookup } from "cinder/lookups";` }, { plugins: [{
    name: "a store that never answers",
    setup(b) {
        b.onResolve({ filter: /^@api\/DataStore$/ }, () => ({ path: "store", namespace: "never" }));
        b.onLoad({ filter: /.*/, namespace: "never" }, () => ({ contents: "export const get = () => new Promise(() => { }), set = async () => { };" }));
    },
}] });
let sent = 0;
const unread = lookup("/users/96", async () => { sent++; return { ok: true, status: 200, text: "{}" }; }).then(r => r.status);
await pass(2000);
const before = sent;
await pass(3000);
check("a pause that can't be read holds nobody for more than a few seconds", [before, sent, await Promise.race([unread, settle().then(() => "hangs")])], [0, 1, 200]);
done();
