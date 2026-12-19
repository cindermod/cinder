// Node test: ReviewDB. "View Reviews" in the user and server menus opens the reviews modal; reviews
// come from ReviewDB's API as Vencord asks for them (warning flag, pages of 50), system reviews
// first, blocked users' left out; failures show a toast and the message as a review. The login asks
// first (naming the app and the scope), sends the code only to ReviewDB's redirect, keeps the token
// in a hidden setting and never logs it; logged in, writing, votes, delete and report.
// Run: node runtime/test/reviewdb_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./quickjs_env.mjs";   // no Intl.DateTimeFormat, as in Cinder (#54 failed to load live)
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-reviewdb-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { default as Plugin, getReviews, logout, loggedIn, loadToken, checkAccount, currentRdbUser, fetchBlocks, APPEAL_URL } from ${JSON.stringify(path.join(R, "plugins/reviewDB/index.tsx"))};`,
    `export * as DataStore from "@api/DataStore";`,
    `export { renderAll } from "cinder/ui";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
const uiSlots = new Map();
const toasts = [];
const restCalls = [], logged = [], notices = [];
let modalsWork = true;
let rdbMe = { discordID: "1", username: "me", profilePhoto: "", type: 0, lastReviewID: 10, blockedUsers: ["7"], notification: null };
let authLocation = "";
const restReply = id => globalThis.__cinderRestDone(id, 200, JSON.stringify({ location: authLocation }), "");
let now = 1000;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => modalsWork,
    noticeShow: (id, text, button) => { notices.push([text, button]); return true; },
    modalClose: key => { uiSlots.delete("modal:" + key); C.modalClosed(key); },
    toast: (text, kind) => { toasts.push([text, kind]); return true; },
    rest: (id, method, url, body) => { restCalls.push([method, url, body]); setImmediate(() => restReply(id)); return true; },
    log: (...a) => logged.push(a.join(" ")),
    imageMarker: src => `[img:${src}]`,
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;

// ReviewDB's API, faked.
const sender = (id, username, extra = {}) => ({ id: +id, discordID: id, username, profilePhoto: `https://cdn.discordapp.com/avatars/${id}/a.png`, badges: [], ...extra });
const review = (id, by, comment, extra = {}) => ({ id, comment, star: 0, timestamp: 1765000000, type: 0, sender: by, ...extra });
const many = Array.from({ length: 60 }, (_, i) => review(100 + i, sender(String(900 + i), "user" + i), "review " + i));
const fetched = [];
let status = 200, offline = false;
const writes = [];   // [method, path, body, Authorization]
let myVotes = [];
globalThis.fetch = async (url, init = {}) => {
    fetched.push(url);
    if (offline) throw new Error("offline");
    const u = new URL(url);
    const json = (body, st = 200) => ({ ok: st === 200, status: st, json: async () => body });
    if (u.pathname === "/api/reviewdb/auth")
        return u.searchParams.get("code") === "good" ? json({ token: "rdb-secret-token" }) : json({ message: "Invalid code" }, 400);
    if (u.pathname === "/api/reviewdb/blocks" && (init.method ?? "GET") === "GET")
        return json([{ discordID: "7", username: "alice", profilePhoto: "" }]);
    if ((init.method ?? "GET") !== "GET" || u.pathname.endsWith("/votes") || u.pathname === "/api/reviewdb/reports") {
        writes.push([init.method ?? "GET", u.pathname.slice("/api/reviewdb".length) + u.search, init.body ? JSON.parse(init.body) : null, init.headers?.Authorization]);
        if (u.pathname.endsWith("/votes")) return json({ votes: myVotes });
        if (u.pathname === "/api/reviewdb/users" && init.method === "POST") return json(rdbMe);
        return json({ message: init.method === "PUT" && u.pathname.endsWith("/reviews") ? "Review added" : "" });
    }
    const id = u.pathname.split("/")[4];
    const offset = +(u.searchParams.get("offset") ?? 0), limit = +(u.searchParams.get("limit") ?? 50);
    let reviews = [], count = 0;
    if (id === "42") {
        reviews = [
            review(1, sender("7", "alice"), "nice person"),
            review(2, sender("8", "blocked"), "mean words"),
            review(3, sender("9", "Warning", {}), "Spamming and writing offensive reviews will result in a ban.", { type: 3 }),
            review(4, sender("10", "bob", { badges: [{ name: "Donor", description: "d", icon: "https://cdn.discordapp.com/badge.png" }] }), "x".repeat(250)),
        ];
        count = 4;
    } else if (id === "1") { reviews = [review(5, sender("7", "alice"), "reviewing you")]; count = 1;
    } else if (id === "50") { reviews = many.slice(offset, offset + limit); count = many.length; }
    return { ok: status === 200, status, json: async () => ({ message: "", reviews, updated: false, hasNextPage: false, reviewCount: count, hasOptedOut: id === "66" }) };
};

const { Plugin, getReviews, renderAll, loggedIn, loadToken, DataStore } = await import(pathToFileURL(bundle).href);
const savedToken = async uid => ((await DataStore.get("rdb-auth")) ?? {})[uid]?.token ?? "";
C.sync();
// READY with a blocked user (relationship type 2).
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, relationships: [{ id: "8", type: 2, user: { id: "8", username: "blocked" } }], guilds: [{ id: "77", name: "Forge", channels: [] }] } }));

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick?.(); renderAll(); };
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const slotOf = prefix => [...uiSlots].find(([k, v]) => k.startsWith(prefix) && v)?.[0];
const tree = slot => JSON.parse(uiSlots.get(slot) || "null");
const click = async (slot, label) => {
    const hit = nodes(tree(slot)).filter(x => x.click && text(x).trim() === label).pop();
    if (!hit) throw new Error(`no "${label}" in ${slot}: ${nodes(tree(slot)).filter(x => x.click).map(text).join(" | ")}`);
    C.uiClick(hit.click, 0); await settle(); await settle();
};
const images = slot => [...text(tree(slot)).matchAll(/\[img:(.*?)\]/g)].map(m => m[1]);
const close = slot => globalThis.__native.modalClose(slot.slice("modal:".length));
const menu = (navId, a, b) => JSON.parse(C.navMenu(navId, a, b)).filter(i => i.plugin === "ReviewDB");

// ---- the API, as Vencord calls it
await getReviews("42");
check("reviews URL: warning shown by default (no flags)", fetched.at(-1), "https://manti.vendicated.dev/api/reviewdb/users/42/reviews?");
Plugin.settings.store.showWarning = false;
await getReviews("42", { offset: 50, limit: 50 });
check("reviews URL: warning off, a later page", fetched.at(-1), "https://manti.vendicated.dev/api/reviewdb/users/42/reviews?flags=2&offset=50&limit=50");
Plugin.settings.store.showWarning = true;
status = 429;
let r = await getReviews("42");
check("429: Vencord's message as a system review, and a failure toast",
    [r.reviews.map(x => [x.type, x.sender.username, x.comment]), toasts.at(-1)], [[[3, "ReviewDB", "You are sending requests too fast. Wait a few seconds and try again."]], ["You are sending requests too fast. Wait a few seconds and try again.", 2]]);
status = 500;
check("other failure: Vencord's message", (await getReviews("42")).reviews[0].comment, "An Error occured while fetching reviews. Please try again later.");
status = 200; offline = true;
check("offline: network error message", (await getReviews("42")).reviews[0].comment, "Network error: Failed to connect to ReviewDB.");
offline = false;

// ---- menus
check("user menu: View Reviews", menu("user-context", "42").map(i => i.label), ["View Reviews"]);
check("server menu: View Reviews", menu("guild-context", "77").map(i => i.label), ["View Reviews"]);

// ---- the modal
toasts.length = 0;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
let modal = slotOf("modal:");
const t = () => text(tree(modal));
check("modal: opens with the user's reviews and count", [!!modal, t().includes("42's Reviews (4 Reviews)")], [true, true]);
const order = ["Spamming and writing", "nice person", "xxxxxxxxxx"].map(s => t().indexOf(s));
check("modal: system review first, then the rest in order", order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), true);
check("modal: blocked user's review left out (setting on)", t().includes("mean words"), false);
check("modal: system tag, dates on user reviews only", [t().includes("SYSTEM"), (t().match(new RegExp(new Date(1765000000 * 1000).toLocaleDateString().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), "g")) ?? []).length], [true, 2]);
check("modal: avatars and badges", images(modal), ["https://cdn.discordapp.com/avatars/9/a.png", "https://cdn.discordapp.com/avatars/7/a.png", "https://cdn.discordapp.com/avatars/10/a.png", "https://cdn.discordapp.com/badge.png"]);
check("modal: a long review cut at 200 with Read more", [t().includes("x".repeat(200) + "..."), t().includes("x".repeat(201))], [true, false]);
await click(modal, "Read more");
check("Read more: the whole review", t().includes("x".repeat(250)), true);
check("no toast on success", toasts, []);

// ---- settings
Plugin.settings.store.hideBlockedUsers = false;
Plugin.settings.store.hideTimestamps = true;
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("blocked users shown when the setting is off; no dates when hidden", [t().includes("mean words"), t().includes(new Date(1765000000 * 1000).toLocaleDateString())], [true, false]);
Plugin.settings.store.hideBlockedUsers = true;
Plugin.settings.store.hideTimestamps = false;

// ---- pages, empty and opted out
close(modal);
C.menuAction("ReviewDB", `guild-context|${menu("guild-context", "50")[0].id}`);
await settle();
modal = slotOf("modal:");
check("60 reviews: first page of 50, Page 1 of 2", [t().includes("review 49"), t().includes("review 50"), t().includes("Page 1 of 2")], [true, false, true]);
await click(modal, "Next");
check("Next: the second page", [fetched.at(-1).endsWith("offset=50&limit=50"), t().includes("review 50"), t().includes("review 49"), t().includes("Page 2 of 2")], [true, true, false, true]);
close(modal);
C.menuAction("ReviewDB", `guild-context|${menu("guild-context", "77")[0].id}`);
await settle();
modal = slotOf("modal:");
check("no reviews: Vencord's placeholder (server)", [t().includes("Forge's Reviews"), t().includes("Looks like nobody reviewed this server yet.")], [true, true]);
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "66")[0].id}`);
await settle();
modal = slotOf("modal:");
check("opted out: says so", t().includes("This user opted out of ReviewDB."), true);

// ---- the login: nothing is granted without the Authorize click
close(modal);
toasts.length = 0;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("logged out: no write box, no votes or actions; a login button", [nodes(tree(modal)).some(x => x.t === "input"), t().includes("▲"), t().includes("Report"), t().includes("Log in to ReviewDB to write a review")], [false, false, false, true]);
await click(modal, "Log in to ReviewDB to write a review");
check("Log in: asks first, naming the app, its id and the scope; nothing sent yet",
    [t().includes("Log in to ReviewDB?"), t().includes("ReviewDB's Discord app"), t().includes("915703782174752809"), t().includes("identify scope"), restCalls.length], [true, true, true, true, 0]);
await click(modal, "Cancel");
check("Cancel: back to the button, nothing sent", [t().includes("Log in to ReviewDB?"), restCalls.length], [false, 0]);

// A redirect elsewhere: the code isn't sent there, no token.
await click(modal, "Log in to ReviewDB to write a review");
authLocation = "https://evil.example/api/reviewdb/auth?code=good";
let before = fetched.length;
await click(modal, "Authorize");
check("authorize request: Discord's endpoint, ReviewDB's app, identify scope only",
    restCalls[0] && [restCalls[0][0], restCalls[0][1], JSON.parse(restCalls[0][2])],
    ["POST", "/oauth2/authorize?client_id=915703782174752809&response_type=code&redirect_uri=https%3A%2F%2Fmanti.vendicated.dev%2Fapi%2Freviewdb%2Fauth&scope=identify", { permissions: "0", authorize: true, integration_type: 0 }]);
check("redirect elsewhere: nothing fetched, no token, failure toast", [fetched.length - before, Plugin.settings.store.token, toasts.at(-1)?.[1]], [0, "", 2]);
authLocation = "https://manti.vendicated.dev/api/reviewdb/auth?code=bad";
await click(modal, "Authorize");
check("ReviewDB refuses the code: its message, no token", [toasts.at(-1), Plugin.settings.store.token], [["Invalid code", 2], ""]);
authLocation = "https://manti.vendicated.dev/api/reviewdb/auth?code=good";
await click(modal, "Authorize");
check("login: code traded at ReviewDB's redirect, token in DataStore under your account (as Vencord's rdb-auth)",
    [fetched.filter(u => u.includes("/auth?")).at(-1), await savedToken("1"), toasts.find(x => x[0] === "Logged in to ReviewDB")?.[1]],
    ["https://manti.vendicated.dev/api/reviewdb/auth?code=good&clientMod=cinder", "rdb-secret-token", 1]);
check("never in settings.json (Backup & Restore exports it)", Plugin.settings.store.token, "");
check("token setting is hidden", Plugin.settings.def.token?.hidden ?? Plugin.options?.token?.hidden, true);

// ---- logged in
myVotes = [{ reviewID: 4, isUpvote: true }];   // bob's, the last review shown (click takes the last match)
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("logged in: your votes fetched with the token", writes.filter(w => w[1] === "/users/42/reviews/votes").at(-1)?.[3], "rdb-secret-token");
check("logged in: a write box (Review @name), votes, Report on others' reviews", [nodes(tree(modal)).some(x => x.t === "input"), JSON.stringify(tree(modal)).includes("Review @42"), t().includes("▲"), t().includes("Report")], [true, true, true, true]);
check("no Delete on others' reviews of someone else", t().includes("Delete"), false);
const input = nodes(tree(modal)).find(x => x.t === "input");
C.uiInput(input.id, "  great person  "); await settle();
writes.length = 0;
await click(modal, "Submit");
check("Submit: PUT the trimmed review with the token", writes[0], ["PUT", "/users/42/reviews", { userid: "42", comment: "great person" }, "rdb-secret-token"]);
check("Submit: ReviewDB's message as a toast, box emptied", [toasts.at(-1)?.[0], nodes(tree(modal)).find(x => x.t === "input")?.value ?? ""], ["Review added", ""]);
writes.length = 0;
await click(modal, "Report");
check("Report asks first, nothing sent", [t().includes("Report this review?"), writes.length], [true, 0]);
await click(modal, "Yes");
check("Report: PUT /reports with the review id", writes[0]?.slice(0, 3), ["PUT", "/reports", { reviewid: 4 }]);
writes.length = 0;
await click(modal, "▲");
check("upvoting a review you upvoted removes the vote", writes[0]?.slice(0, 2), ["DELETE", "/reviews/4/vote"]);
writes.length = 0;
await click(modal, "▼");
check("downvote", writes[0]?.slice(0, 3), ["POST", "/reviews/4/vote", { isUpvote: false }]);

// your own profile: Delete on others' reviews of you, asked first
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "1")[0].id}`);
await settle();
modal = slotOf("modal:");
check("your profile: Delete on a review of you", t().includes("Delete"), true);
writes.length = 0;
await click(modal, "Delete");
check("Delete asks first, nothing sent", [t().includes("Delete this review?"), writes.length], [true, 0]);
await click(modal, "No");
check("No: nothing sent", writes.length, 0);
await click(modal, "Delete");
await click(modal, "Yes");
check("Delete: Vencord's DELETE with the review id", writes[0]?.slice(0, 3), ["DELETE", "/users/5/reviews", { reviewid: 5 }]);
close(modal);
check("the token is never logged or shown", logged.some(l => l.includes("rdb-secret-token")) || toasts.some(x => String(x[0]).includes("rdb-secret-token")), false);

// ---- your account: fetched after login; blocks on your profile
const { logout, checkAccount, currentRdbUser, fetchBlocks, APPEAL_URL } = await import(pathToFileURL(bundle).href);
check("after login: your ReviewDB account fetched", currentRdbUser()?.username, "me");
C.menuAction("ReviewDB", `user-context|${menu("user-context", "1")[0].id}`);
await settle();
modal = slotOf("modal:");
check("your profile: a blocked author's review tagged, with Unblock", [t().includes("BLOCKED"), t().includes("Unblock")], [true, true]);
writes.length = 0;
await click(modal, "Unblock");
check("Unblock: PATCH /blocks, no confirm (as Vencord)", writes[0]?.slice(0, 3), ["PATCH", "/blocks", { action: "unblock", discordId: "7" }]);
check("Unblock: tag gone, Block offered", [t().includes("BLOCKED"), t().includes("Block")], [false, true]);
writes.length = 0;
await click(modal, "Block");
check("Block asks first, nothing sent", [t().includes("Block this user?"), writes.length], [true, 0]);
await click(modal, "Yes");
check("Block: PATCH /blocks", writes[0]?.slice(0, 3), ["PATCH", "/blocks", { action: "block", discordId: "7" }]);
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("no Block on someone else's profile", t().includes("Block"), false);
close(modal);
writes.length = 0;
check("blocked users list: GET /blocks with the token", [(await fetchBlocks()).map(b => b.username), writes.length], [["alice"], 0]);

// ---- ReviewDB admins may delete any review
rdbMe = { ...rdbMe, type: 1 };
await checkAccount();
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("admin: Delete on others' reviews", t().includes("Delete"), true);
close(modal);
rdbMe = { ...rdbMe, type: 0 };

// ---- start: new reviews and ReviewDB's notifications
toasts.length = 0;
Plugin.settings.store.lastReviewId = 0;
await checkAccount();
check("first start: the newest review remembered, no toast", [Plugin.settings.store.lastReviewId, toasts.length], [10, 0]);
rdbMe = { ...rdbMe, lastReviewID: 12 };
await checkAccount();
check("a newer review: You have new reviews", [toasts.at(-1)?.[0], Plugin.settings.store.lastReviewId], ["You have new reviews on your profile!", 12]);
toasts.length = 0;
Plugin.settings.store.notifyReviews = false;
rdbMe = { ...rdbMe, lastReviewID: 13 };
await checkAccount();
check("notifyReviews off: no toast", toasts.length, 0);
Plugin.settings.store.notifyReviews = true;

rdbMe = { ...rdbMe, notification: { id: 99, title: "Banned", content: "You were banned for spam", type: 1 } };
writes.length = 0;
await checkAccount();
modal = slotOf("modal:");
check("ban notification: a modal with its text, OK and Appeal; marked read",
    [t().includes("Banned"), t().includes("You were banned for spam"), t().includes("Appeal"), writes.filter(w => w[0] === "PATCH").map(w => w[1])], [true, true, true, ["/notifications?id=99"]]);
close(modal);
check("the appeal link carries no token", APPEAL_URL.includes("rdb-secret-token") || APPEAL_URL.includes("token="), false);
modalsWork = false;
rdbMe = { ...rdbMe, notification: { id: 100, title: "Warning", content: "Be nice", type: 3 } };
await checkAccount();
check("no modals on this build: the notice bar instead", notices.at(-1), ["ReviewDB: Warning: Be nice", "OK"]);
modalsWork = true;
rdbMe = { ...rdbMe, notification: null };

// ---- log out
await logout();
check("the token is never logged or shown (to the end)", logged.some(l => l.includes("rdb-secret-token")) || toasts.some(x => String(x[0]).includes("rdb-secret-token")), false);
check("Log out clears the token and your account", [await savedToken("1"), loggedIn(), Plugin.settings.store.token, currentRdbUser()], ["", false, "", null]);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("logged out again: read-only", [nodes(tree(modal)).some(x => x.t === "input"), t().includes("Log in to ReviewDB to write a review")], [false, true]);

// ---- one login per Discord account, read again on an account switch (CONNECTION_OPEN after READY)
await DataStore.set("rdb-auth", { 1: { token: "tok-one" }, 2: { token: "tok-two" } });
const readyAs = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "u" + id }, relationships: [], guilds: [] } }));
readyAs("2");
await settle();
check("switched to account 2: its own login", loggedIn(), true);
const writesBefore = writes.length;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
check("and its token is the one sent", writes.slice(writesBefore).find(w => w[1] === "/users/42/reviews/votes")?.[3], "tok-two");
await DataStore.set("rdb-auth", { 1: { token: "tok-one" } });
readyAs("2");
await settle();
check("an account without a login is logged out, not using another's", loggedIn(), false);

// ---- a token an earlier build left in settings.json moves to DataStore
await DataStore.set("rdb-auth", {});
Plugin.settings.store.token = "legacy-token";
readyAs("1");
await loadToken();
check("legacy setting: moved to DataStore, emptied in settings", [await savedToken("1"), Plugin.settings.store.token, loggedIn()], ["legacy-token", "", true]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
