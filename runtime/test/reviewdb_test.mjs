// Node test: ReviewDB. "View Reviews" in the user and server menus opens the reviews modal; reviews
// come from ReviewDB's API as Vencord asks for them (warning flag, pages of 50), system reviews
// first, blocked users' left out; failures show a toast and the message as a review. The login asks
// first (naming the app and the scope), sends the code only to ReviewDB's redirect, keeps the token
// in DataStore per Discord account (never settings.json), drops a login or account answer that
// lands after an account switch, forgets a login ReviewDB answers 401 to, and never logs or shows
// the token; logged in: writing (1000-char limit), votes, delete, report, once per click burst;
// blocks, "new reviews" per account and ReviewDB's notifications (modal or notice bar).
// Run: node runtime/test/reviewdb_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";
import "./quickjs_env.mjs";   // no Intl.DateTimeFormat, as in Cinder (#54 failed to load live)

const stored = new Map();
const uiSlots = new Map();
const toasts = [];
const restCalls = [], logged = [], notices = [], cleared = [], opened = [];
let modalsWork = true;
let deferClose = false;
const closing = [];
let rdbMe = { discordID: "1", username: "me", profilePhoto: "", type: 0, lastReviewID: 10, blockedUsers: ["7"], notification: null };
// Account 2's ReviewDB account (answered for its token): an admin, nobody blocked.
const rdbTwo = { discordID: "2", username: "two", profilePhoto: "", type: 1, lastReviewID: 20, blockedUsers: [], notification: null };
let usersFail = false, blocksFail = false;
let extraBlocks = [];
const blockReads = [];   // the Authorization of each GET /blocks
let authLocation = "";
let holdRest = false;
const heldRest = [];
const restReply = id => globalThis.__cinderRestDone(id, 200, JSON.stringify({ location: authLocation }), "");
let now = 1000, enabled = true;
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: key => { if (modalsWork) queueMicrotask(() => C.modalDrawn?.(key)); return modalsWork; },
    noticeShow: (id, text, button) => { notices.push([text, button, id]); return true; },
    noticeClear: id => { cleared.push(id); },
    openUrl: url => { opened.push(url); },
    modalClose: key => {
        if (deferClose) closing.push(key);
        else { uiSlots.delete("modal:" + key); C.modalClosed(key); }
    },
    toast: (text, kind) => { toasts.push([text, kind]); return true; },
    // holdRest: the authorize answer waits until released (an account switch in between)
    rest: (id, method, url, body) => { restCalls.push([method, url, body]); if (holdRest) heldRest.push(id); else setImmediate(() => restReply(id)); return true; },
    log: (...a) => logged.push(a.join(" ")),
    imageMarker: src => `[img:${src}]`,
});

// ReviewDB's API, faked.
const sender = (id, username, extra = {}) => ({ id: +id, discordID: id, username, profilePhoto: `https://cdn.discordapp.com/avatars/${id}/a.png`, badges: [], ...extra });
const review = (id, by, comment, extra = {}) => ({ id, comment, star: 0, timestamp: 1765000000, type: 0, sender: by, ...extra });
const many = Array.from({ length: 60 }, (_, i) => review(100 + i, sender(String(900 + i), "user" + i), "review " + i));
const shrinking = [...many.slice(0, 50), review(551, sender("1", "author"), "last on page two")];
const fetched = [];
let status = 200, offline = false;
const writes = [];   // [method, path, body, Authorization]
const redirects = [];   // each request's redirect option
let myVotes = [];
let apiStatus = 200;    // what ReviewDB's write/vote endpoints answer (401: the token is dead)
let macFetch = false;   // macOS's fetch: redirect "manual" rejects (core/js.cpp)
let gate = null;        // { match(url), wait: Promise }: that request waits
let bobScore = 0;
globalThis.fetch = async (url, init = {}) => {
    fetched.push(url);
    if (offline) throw new Error("offline");
    if (macFetch && init.redirect === "manual") throw new TypeError(`fetch ${url}: redirect: manual not supported on macOS`);
    const u = new URL(url);
    redirects.push([u.pathname.slice("/api/reviewdb".length), init.redirect ?? "follow"]);
    if (gate?.match(u, init)) await gate.wait;
    const json = (body, st = 200) => ({ ok: st === 200, status: st, json: async () => body });
    if (u.pathname === "/api/reviewdb/auth")
        return u.searchParams.get("code") === "good" ? json({ token: "rdb-secret-token" }) : json({ message: "Invalid code" }, 400);
    if (u.pathname === "/api/reviewdb/blocks" && (init.method ?? "GET") === "GET") {
        blockReads.push(init.headers?.Authorization);
        return blocksFail ? json({ message: "Internal error" }, 500) : json([...extraBlocks, { discordID: "7", username: "alice", profilePhoto: "" }]);
    }
    if ((init.method ?? "GET") !== "GET" || u.pathname.endsWith("/votes") || u.pathname === "/api/reviewdb/reports") {
        writes.push([init.method ?? "GET", u.pathname.slice("/api/reviewdb".length) + u.search, init.body ? JSON.parse(init.body) : null, init.headers?.Authorization]);
        if (apiStatus === 401) return json({ success: false, message: "Unauthorized" }, 401);
        if (apiStatus === 302) return { ok: false, status: 302, json: async () => { throw new Error("no body"); } };
        if (u.pathname.endsWith("/votes")) return json({ votes: myVotes });
        if (u.pathname === "/api/reviewdb/users" && init.method === "POST")
            return usersFail ? json({ message: "Internal error" }, 500) : json(init.headers?.Authorization === "tok-two" ? rdbTwo : rdbMe);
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
            review(4, sender("10", "bob", { badges: [{ name: "Donor", description: "d", icon: "https://cdn.discordapp.com/badge.png" }] }), "x".repeat(250), { score: bobScore }),
        ];
        count = 4;
    } else if (id === "1") { reviews = [review(5, sender("7", "alice"), "reviewing you")]; count = 1;
    } else if (id === "43") { reviews = [review(6, sender("1", "me"), "my old review")]; count = 1;
    } else if (id === "44") {
        reviews = [
            review(7, sender("7", "alice"), "**so nice**\nsays <@1>\n> quoted"),
            review(8, sender("10", "bob"), "the end: ||everyone leaves||"),
            review(9, sender("11", "carol"), "**long** " + "z".repeat(190) + "👩‍💻 more ||late||"),
        ];
        count = 3;
    } else if (id === "45") {
        // Two pages: the same places hold other reviews.
        reviews = offset ? [review(400, sender("901", "dave"), "page two ||still hidden|| " + "w".repeat(250))]
            : [review(300, sender("900", "erin"), "a".repeat(190) + " ||the murderer is the gardener|| the end")];
        count = 51;
    } else if (id === "50") { reviews = many.slice(offset, offset + limit); count = many.length; }
    else if (id === "52") { reviews = shrinking.slice(offset, offset + limit); count = shrinking.length; }
    else if (id === "53") { reviews = [review(552, sender("8", "blocked"), "hidden")]; count = 1; }
    return { ok: status === 200, status, json: async () => ({ message: "", reviews, updated: false, hasNextPage: false, reviewCount: count, hasOptedOut: id === "66" }) };
};

const [{ default: Plugin, getReviews, login, addReview, deleteReview, loggedIn, loadToken, logout, checkAccount, refreshUser, currentRdbUser, fetchBlocks, blockUser, isBlocked, APPEAL_URL }, { renderAll }, DataStore] =
    await bundle(["plugins/reviewDB/index.tsx", "cinder/ui", "@api/DataStore"]);
const seenId = async uid => ((await DataStore.get("rdb-last-review")) ?? {})[uid];
const savedToken = async uid => ((await DataStore.get("rdb-auth")) ?? {})[uid]?.token ?? "";
C.sync();
// READY with a blocked user (relationship type 2).
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, relationships: [{ id: "8", type: 2, user: { id: "8", username: "blocked" } }], guilds: [{ id: "77", name: "Forge", channels: [] }] } }));

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick?.(); renderAll(); };
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const slotOf = prefix => [...uiSlots].find(([k, v]) => k.startsWith(prefix) && v)?.[0];
const tree = slot => JSON.parse(uiSlots.get(slot) || "null");
const readyAs = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "u" + id }, relationships: [{ id: "8", type: 2, user: { id: "8", username: "blocked" } }], guilds: [] } }));
// Two clicks before Cinder renders again (a fast double click): both reach the same handler.
const clickTwice = async (slot, label) => {
    const hit = nodes(tree(slot)).filter(x => x.click && text(x).trim() === label).pop();
    if (!hit) throw new Error(`no "${label}" in ${slot}`);
    C.uiClick(hit.click, 0); C.uiClick(hit.click, 0); await settle(); await settle();
};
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
check("a profile's ... menu: View Reviews", menu("user-profile-actions", "42").map(i => i.label), ["View Reviews"]);
check("server menu: View Reviews", menu("guild-context", "77").map(i => i.label), ["View Reviews"]);
check("View Reviews has Vencord's icon", [menu("user-context", "42")[0].icon, menu("guild-context", "77")[0].icon], ["WindowLaunch", "WindowLaunch"]);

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
check("no reviews: Vencord's placeholder (server)", [t().includes("Forge's Reviews"), t().includes("Looks like nobody reviewed this server yet. You could be the first!")], [true, true]);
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

// The account changes while Discord authorizes: that code isn't traded, nothing is saved.
authLocation = "https://manti.vendicated.dev/api/reviewdb/auth?code=good";
holdRest = true;
before = fetched.length;
await click(modal, "Authorize");
readyAs("2");
holdRest = false;
restReply(heldRest.shift());
await settle(); await settle();
check("account switch during authorize: code not traded, nothing saved, says why",
    [fetched.length - before, await savedToken("1"), await savedToken("2"), loggedIn(), toasts.at(-1)?.[0].includes("account changed")], [0, "", "", false, true]);
const reopenLogin = async () => {
    check("an account switch dismisses the previous login prompt", !!tree(modal), false);
    if (tree(modal)) close(modal);
    readyAs("1");
    await settle();
    C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
    await settle();
    modal = slotOf("modal:");
    await click(modal, "Log in to ReviewDB to write a review");
};
// ... or while ReviewDB trades the code: the token isn't kept for either account.
await reopenLogin();
let release;
gate = { match: u => u.pathname === "/api/reviewdb/auth", wait: new Promise(r => { release = r; }) };
await click(modal, "Authorize");
readyAs("2");
release();
gate = null;
await settle(); await settle();
check("account switch during the code trade: token dropped for both accounts",
    [await savedToken("1"), await savedToken("2"), loggedIn(), toasts.at(-1)?.[0].includes("account changed")], ["", "", false, true]);
await reopenLogin();
redirects.length = 0;
await click(modal, "Authorize");
check("login: code traded at ReviewDB's redirect, token in DataStore under your account (as Vencord's rdb-auth)",
    [fetched.filter(u => u.includes("/auth?")).at(-1), await savedToken("1"), toasts.find(x => x[0] === "Logged in to ReviewDB")?.[1]],
    ["https://manti.vendicated.dev/api/reviewdb/auth?code=good&clientMod=cinder", "rdb-secret-token", 1]);
check("never in settings.json (Backup & Restore exports it)", Plugin.settings.store.token, "");
check("the code trade doesn't follow redirects", redirects.filter(r => r[0] === "/auth").map(r => r[1]), ["manual"]);
check("token setting is hidden", Plugin.settings.def.token?.hidden ?? Plugin.options?.token?.hidden, true);

// ---- logged in
myVotes = {};
const pageWithNoVotes = await getReviews("42", { fetchVotes: true });
check("an unreadable vote list leaves the reviews available", pageWithNoVotes.reviews.map(r => r.id), [1, 2, 3, 4]);
myVotes = [null, { reviewID: 1, isUpvote: false }, { reviewID: 2, isUpvote: "false" }, { reviewID: "3", isUpvote: true },
    { reviewID: 4, isUpvote: true }, { reviewID: 4 }];
const pageWithVotes = await getReviews("42", { fetchVotes: true });
check("keep valid upvotes and downvotes when another entry is incomplete", pageWithVotes.reviews.map(r => r.userVote), [false, null, null, true]);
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
check("Submit: ReviewDB's message as a toast, box emptied", [toasts.at(-1)?.[0], nodes(tree(modal)).find(x => x.t === "input")?.v], ["Review added", ""]);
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
check("ReviewDB's requests with the token don't follow redirects", [...new Set(redirects.filter(r => r[0] !== "/auth" && !/^\/users\/\d+\/reviews$/.test(r[0]) || r[0].includes("/vote")).map(r => r[1]))], ["manual"]);
writes.length = 0;
await clickTwice(modal, "▲");
check("a fast double click on a vote sends one request", writes.map(w => w.slice(0, 2)), [["POST", "/reviews/4/vote"]]);
const scoreShown = () => nodes(tree(modal)).filter(x => x.t === "text" && /^-?\d+$/.test(x.s)).map(x => x.s);
// The review fetched anew (after a submit): its score and your vote follow it, as Vencord's.
bobScore = 7;
myVotes = [];
C.uiInput(nodes(tree(modal)).find(x => x.t === "input").id, "again"); await settle();
await click(modal, "Submit");
check("refetched: the shown scores are ReviewDB's again (alice 0, bob 7)", scoreShown(), ["0", "7"]);
bobScore = 0;
writes.length = 0;
C.uiInput(nodes(tree(modal)).find(x => x.t === "input").id, "twice"); await settle();
await clickTwice(modal, "Submit");
check("a fast double click on Submit sends one review", writes.filter(w => w[0] === "PUT").length, 1);

const draft = () => nodes(tree(modal)).find(x => x.t === "input");
const writeDraft = async value => { C.uiInput(draft().id, value); await settle(); };
const submitClick = () => nodes(tree(modal)).filter(x => x.click && text(x).trim() === "Submit").pop().click;
writes.length = 0;
await writeDraft("first version");
const staleSubmit = submitClick();
await writeDraft("changed after click");
C.uiClick(staleSubmit, 0);
await settle(); await settle();
check("a queued click from the old draft cannot submit its replacement",
    [writes.filter(w => w[0] === "PUT").length, draft()?.v], [0, "changed after click"]);
await writeDraft("current version");
await click(modal, "Submit");
check("a current click still submits and clears", [writes.filter(w => w[0] === "PUT").at(-1)?.[2].comment, draft()?.v], ["current version", ""]);
for (const replacement of ["second review", "first review"]) {
    writes.length = 0;
    await writeDraft("first review");
    gate = { match: (u, init) => u.pathname.endsWith("/reviews") && init.method === "PUT", wait: new Promise(r => { release = r; }) };
    await click(modal, "Submit");
    check("submit is still in flight", t().includes("Sending..."), true);
    await writeDraft("still editing");
    await writeDraft(replacement);
    check("the newer draft is visible while waiting", draft()?.v, replacement);
    gate = null;
    release();
    await settle(); await settle(); await settle();
    check("a reply only clears the draft that was sent, even after retyping it", draft()?.v, replacement);
    check("only the original review went out", writes.filter(w => w[0] === "PUT").map(w => w[2].comment), ["first review"]);
}
await writeDraft("");

// The length limit (1000, as Unbound's client).
writes.length = 0;
C.uiInput(nodes(tree(modal)).find(x => x.t === "input").id, "y".repeat(950)); await settle();
check("near the limit: a counter", [t().includes("950/1000"), t().includes("too long")], [true, false]);
C.uiInput(nodes(tree(modal)).find(x => x.t === "input").id, "y".repeat(1001)); await settle();
const submitNode = () => nodes(tree(modal)).filter(x => text(x).trim() === "Submit").pop();
check("over it: says so, Submit disabled (dimmed, no click)", [t().includes("1001/1000 (too long)"), !!submitNode(), submitNode()?.click ?? null], [true, true, null]);
check("over it: nothing sent", writes.length, 0);
C.uiInput(nodes(tree(modal)).find(x => x.t === "input").id, "y".repeat(1000)); await settle();
await click(modal, "Submit");
check("exactly 1000: sent", writes.filter(w => w[0] === "PUT").map(w => w[2].comment.length), [1000]);

// A profile you already reviewed: Vencord's "Update review" placeholder.
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "43")[0].id}`);
await settle();
modal = slotOf("modal:");
check("your review is there: Update review for @name, an Update button", [JSON.stringify(tree(modal)).includes("Update review for @43"), t().includes("Update")], [true, true]);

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
await clickTwice(modal, "Yes");
check("Delete: Vencord's DELETE with the review id, once however fast Yes is clicked", writes.filter(w => w[0] === "DELETE").map(w => w.slice(0, 3)), [["DELETE", "/users/5/reviews", { reviewid: 5 }]]);
close(modal);
const tokenShown = tok => logged.some(l => l.includes(tok)) || toasts.some(x => String(x[0]).includes(tok)) || notices.some(x => String(x[0]).includes(tok)) || opened.some(u => u.includes(tok));
check("the token is never logged or shown (logs, toasts, notices, opened links)", tokenShown("rdb-secret-token"), false);

// A second delivery of Delete is not an answer to a new question.
const reviewButton = label => nodes(tree(modal)).find(n => n.click && text(n).trim() === label)?.click;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "1")[0].id}`);
await settle();
modal = slotOf("modal:");
const oldDelete = reviewButton("Delete");
await settle();
check("a redraw keeps the same Delete action", reviewButton("Delete"), oldDelete);
writes.length = 0;
await click(modal, "Delete");
C.uiClick(oldDelete, 0); await settle(); await settle();
check("a queued Delete never answers Yes", [writes.some(w => w[0] === "DELETE"), !!reviewButton("Yes")], [false, true]);
close(modal);

// ---- your account: fetched after login; blocks on your profile
check("after login: your ReviewDB account fetched", currentRdbUser()?.username, "me");
C.menuAction("ReviewDB", `user-context|${menu("user-context", "1")[0].id}`);
await settle();
modal = slotOf("modal:");
check("your profile: a blocked author's review tagged, with Unblock", [t().includes("BLOCKED"), t().includes("Unblock")], [true, true]);
writes.length = 0;
await clickTwice(modal, "Unblock");
check("Unblock: one PATCH /blocks however fast it's clicked, no confirm (as Vencord)", writes.map(w => w.slice(0, 3)), [["PATCH", "/blocks", { action: "unblock", discordId: "7" }]]);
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
blockReads.length = 0;
check("blocked users list: GET /blocks with the token", [(await fetchBlocks()).map(b => b.username), blockReads], [["alice"], ["rdb-secret-token"]]);
// In the settings: the list, or, when ReviewDB can't be asked, says so with Retry (not "No blocked users").
const account = () => JSON.parse(uiSlots.get("setting:ReviewDB:account") || "null");
const accountText = () => text(account());
const clickAccount = async label => {
    const hit = nodes(account()).filter(x => x.click && text(x).trim() === label).pop();
    if (!hit) throw new Error(`no "${label}" in the account setting: ${accountText()}`);
    C.uiClick(hit.click, 0); await settle(); await settle();
};
C.settingsExpanded("ReviewDB", true);
await settle();
blocksFail = true;
await clickAccount("Manage Blocked Users");
check("blocked users can't be loaded: says so, with Retry", [accountText().includes("Couldn't load your blocked users"), accountText().includes("No blocked users"), accountText().includes("Retry")], [true, false, true]);
blocksFail = false;
extraBlocks = ["100", "101", "102"].map(discordID => ({ discordID, username: "u" + discordID, profilePhoto: "" }));
await clickAccount("Retry");
check("Retry: the list", [accountText().includes("alice"), accountText().includes("Unblock")], [true, true]);
// One click burst targets a single user, even if a different user is now first.
const unblocks = () => nodes(account()).filter(n => n.click && text(n).trim() === "Unblock").map(n => n.click);
const revoked = () => writes.filter(w => w[0] === "PATCH").map(w => w[2].discordId);
writes.length = 0;
const [firstUnblock] = unblocks();
C.uiClick(firstUnblock, 0); C.uiClick(firstUnblock, 0); await settle(); await settle();
check("one unblock per click burst in settings", revoked(), ["100"]);
C.uiClick(firstUnblock, 0); await settle(); await settle();
check("a late unblock cannot release the next user", revoked(), ["100"]);
const [unblockB, unblockC] = unblocks();
C.uiClick(unblockB, 0); C.uiClick(unblockC, 0); await settle(); await settle();
check("two different unblocks keep both results", [revoked(), unblocks().length], [["100", "101", "102"], 1]);
extraBlocks = [];
C.settingsExpanded("ReviewDB", false);
await refreshUser();

// Your ReviewDB account not known yet (its fetch failed): no Block or Unblock offered, no wrong
// tag; the reviews modal asks again, and then they show.
usersFail = true;
await refreshUser();
check("account fetch failed: not known", currentRdbUser(), null);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "1")[0].id}`);
await settle();
modal = slotOf("modal:");
check("unknown account: no Block / Unblock / tag on your profile", [t().includes("Block"), t().includes("BLOCKED")], [false, false]);
close(modal);
usersFail = false;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "1")[0].id}`);
await settle(); await settle();
modal = slotOf("modal:");
check("the modal asks for it: tag and Unblock show", [currentRdbUser()?.discordID, t().includes("BLOCKED"), t().includes("Unblock")], ["1", true, true]);
close(modal);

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
await DataStore.set("rdb-last-review", {});
await checkAccount();
check("first start: the newest review remembered (per account), no toast", [await seenId("1"), toasts.length], [10, 0]);
rdbMe = { ...rdbMe, lastReviewID: 12 };
await checkAccount();
check("a newer review: You have new reviews", [toasts.at(-1)?.[0], await seenId("1")], ["You have new reviews on your profile!", 12]);
toasts.length = 0;
Plugin.settings.store.notifyReviews = false;
rdbMe = { ...rdbMe, lastReviewID: 13 };
await checkAccount();
check("notifyReviews off: no toast", toasts.length, 0);
Plugin.settings.store.notifyReviews = true;

rdbMe = { ...rdbMe, notification: { id: 99, title: "Banned", content: "You were **banned** for spam", type: 1 } };
writes.length = 0;
await checkAccount();
modal = slotOf("modal:");
const readNow = () => writes.filter(w => w[0] === "PATCH").map(w => w[1]);
await checkAccount();
check("only shown: not read yet, and no second window after a reconnect", [readNow(), [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).length], [[], 1]);
const banText = t();
close(modal);
await settle();
check("Discord closed it, maybe because it quits: not marked read yet", readNow(), []);
for (let i = 0; i < 14; i++) await settle();
check("ban notification: a modal with its text, OK and Appeal; marked read once closed",
    [banText.includes("Banned"), banText.includes("You were banned for spam"), banText.includes("Appeal"), readNow()], [true, true, true, ["/notifications?id=99"]]);
await checkAccount();
check("not again in this session", slotOf("modal:"), undefined);
// ReviewDB's /api/redirect without the token answers 400 "You did not provide a token"; its appeal
// page logs in on its own (checked 2026-12-20).
check("Appeal: ReviewDB's appeal page, no token in the URL", APPEAL_URL, "https://reviewdb.mantikafasi.dev/dashboard/appeal");
modalsWork = false;
const shownBefore = notices.length;
rdbMe = { ...rdbMe, notification: { id: 102, title: "News", content: "Hello", type: 3 } };
await checkAccount();
await settle(); await settle();
await checkAccount();
modalsWork = true;
await settle(); await settle();
check("Discord takes no window yet: it comes as soon as it does, once, and not in the bar", [text(tree(slotOf("modal:"))).includes("Hello"), notices.length], [true, shownBefore]);
close(slotOf("modal:"));
await settle();
modalsWork = false;
rdbMe = { ...rdbMe, notification: { id: 100, title: "Warning", content: "Be **nice**", type: 3 } };
await checkAccount();
for (let i = 0; i < 45; i++) await settle();
check("no modals on this build: the notice bar instead", notices.at(-1)?.slice(0, 2), ["ReviewDB: Warning: Be nice", "OK"]);
C.noticeEvent(notices.at(-1)[2], "button");
await settle();
check("... and marks it read", readNow().at(-1), "/notifications?id=100");
check("the notice bar's OK closes it", cleared.includes(notices.at(-1)[2]), true);
rdbMe = { ...rdbMe, notification: { id: 101, title: "Banned", content: "Banned again", type: 1 } };
opened.length = 0;
await checkAccount();
await settle();
C.noticeEvent(notices.at(-1)[2], "button");
await settle();
check("the notice bar's Appeal opens the appeal page and closes it", [notices.at(-1)?.[1], opened, cleared.includes(notices.at(-1)[2])], ["Appeal", [APPEAL_URL], true]);
modalsWork = true;
rdbMe = { ...rdbMe, notification: null };

// ---- log out
await logout();
check("the token is never logged or shown (to the end)", tokenShown("rdb-secret-token"), false);
check("Log out clears the token and your account", [await savedToken("1"), loggedIn(), Plugin.settings.store.token, currentRdbUser()], ["", false, "", null]);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
check("logged out again: read-only", [nodes(tree(modal)).some(x => x.t === "input"), t().includes("Log in to ReviewDB to write a review")], [false, true]);

// ---- markdown, as Vencord's (Parser), and a badge's name on hover
const hover = nodes(tree(modal)).find(x => x.hv && text(x).includes("badge.png"));
check("a badge can be hovered", !!hover, true);
C.uiClick(hover.click, 3); await settle();
check("hovering a badge names it", t().includes("Donor"), true);
close(modal);
C.menuAction("ReviewDB", `user-profile-actions|${menu("user-profile-actions", "44")[0].id}`);
await settle();
modal = slotOf("modal:");
check("markdown: markers gone, mentions named, a bold line bold",
    [t().includes("**"), t().includes("says @u1"), t().includes("> quoted"), nodes(tree(modal)).some(x => x.st?.weight === 700 && text(x) === "so nice")], [false, true, false, true]);
check("a spoiler stays hidden", [t().includes("[spoiler]"), t().includes("everyone leaves")], [true, false]);
check("the cut review keeps its dots on the line; no Show spoilers for a spoiler past the cut",
    [t().includes("z..."), (t().match(/Show spoilers/g) ?? []).length], [true, 1]);
check("review preview stops before a joined emoji", t().includes("z".repeat(190) + "..."), true);
await click(modal, "Show spoilers");
check("Show spoilers: that review as written", [t().includes("||everyone leaves||"), t().includes("late")], [true, false]);
await click(modal, "Read more");
check("Read more: the rest, its spoiler hidden too", [t().includes("[spoiler]"), t().includes("late")], [true, false]);
check("Read more restores the whole emoji", t().includes("👩‍💻 more"), true);

close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "45")[0].id}`);
await settle();
modal = slotOf("modal:");
check("a spoiler across the cut: hidden, not shown up to it", [t().includes("murder"), t().includes("[spoiler]..."), t().includes("Show spoilers")], [false, true, true]);
await click(modal, "Show spoilers");
check("... Show spoilers: all of the review", [t().includes("||the murderer is the gardener|| the end"), t().includes("Read more")], [true, false]);
await click(modal, "Next");
check("the next page: another review in that place, hidden and cut again", [t().includes("page two"), t().includes("still hidden"), t().includes("w".repeat(250))], [true, false, false]);
await DataStore.set("rdb-auth", { 1: { token: "tok-one" } });
await loadToken();
close(modal);
C.menuAction("ReviewDB", `user-context|${menu("user-context", "45")[0].id}`);
await settle();
modal = slotOf("modal:");
await click(modal, "Report");
check("a question asked on page one", t().includes("Report this review?"), true);
const nextOnFirst = reviewButton("Next"), yesOnFirst = reviewButton("Yes"), voteOnFirst = reviewButton("▲");
await click(modal, "Next");
check("... isn't asked about the review on page two", [t().includes("page two"), t().includes("Report this review?")], [true, false]);
await click(modal, "Report");
writes.length = 0;
C.uiClick(yesOnFirst, 0); C.uiClick(voteOnFirst, 0); await settle(); await settle();
check("votes and answers on page one cannot reach page two", [writes.length, !!reviewButton("Yes")], [0, true]);
if (reviewButton("Yes")) {
    const yes = reviewButton("Yes");
    C.uiClick(reviewButton("No"), 0); C.uiClick(yes, 0); await settle(); await settle();
    check("No rejects another answer before the redraw", writes.length, 0);
}
C.uiClick(nextOnFirst, 0); await settle(); await settle();
check("another Next is never Previous", t().includes("page two"), true);
close(modal);

C.menuAction("ReviewDB", `user-context|${menu("user-context", "52")[0].id}`);
await settle();
modal = slotOf("modal:");
await click(modal, "Next");
check("review 51 has its own page", [t().includes("last on page two"), t().includes("Page 2 of 2")], [true, true]);
await writeDraft("keep this while paging");
check("a draft is present before the delete", draft()?.v, "keep this while paging");
await click(modal, "Delete");
const beforeDelete = fetched.length;
shrinking.pop();
await click(modal, "Yes");
await settle(); await settle(); await settle();
check("after deleting the last review on page two, show the previous page",
    [t().includes("review 49"), t().includes("nobody reviewed"), t().includes("Page 2"), t().includes("last on page two")], [true, false, false, false]);
check("return to the last available page once", fetched.slice(beforeDelete).filter(url => url.includes("/users/52/reviews?")).map(url =>
    new URL(url).searchParams.get("offset")), ["50", null]);
check("losing the pager does not drop a draft", draft()?.v, "keep this while paging");
close(modal);

C.menuAction("ReviewDB", `user-context|${menu("user-context", "53")[0].id}`);
await settle();
modal = slotOf("modal:");
check("a page of hidden reviews is different from an empty profile",
    [t().includes("No visible reviews on this page."), t().includes("nobody reviewed")], [true, false]);
close(modal);

// ---- one login per Discord account, read again on an account switch (CONNECTION_OPEN after READY)
await DataStore.set("rdb-auth", { 1: { token: "tok-one" }, 2: { token: "tok-two" } });
myVotes = [{ reviewID: 4, isUpvote: true }];
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
await writeDraft("account one's review");
readyAs("1");
await settle();
check("a reconnect as the same user keeps the draft", draft()?.v, "account one's review");
const previousInput = draft().id, previousSubmit = submitClick();
const previousVote = nodes(tree(modal)).filter(x => x.click && text(x).trim() === "▲").pop().click;
gate = { match: u => u.pathname === "/api/reviewdb/users/44/reviews", wait: new Promise(r => { release = r; }) };
C.menuAction("ReviewDB", `user-context|${menu("user-context", "44")[0].id}`);
await settle();
const pendingModal = [...uiSlots].find(([k, v]) => k !== modal && k.startsWith("modal:") && v)?.[0];
check("a second reviews window is waiting on the old account", text(tree(pendingModal)).includes("Loading reviews..."), true);
myVotes = [];
const previousWrites = writes.length;
toasts.length = 0;
readyAs("2");
await settle(); await settle();
check("an open modal never shows the other account's draft", JSON.stringify(tree(modal)).includes("account one's review"), false);
C.uiInput(previousInput, "a delayed edit");
await settle();
check("a delayed input event cannot cross accounts", JSON.stringify(tree(modal)).includes("a delayed edit"), false);
if (draft()) await writeDraft("new account's own text");
C.uiClick(previousSubmit, 0);
await settle(); await settle();
check("the old submit cannot write under the new account", writes.slice(previousWrites).filter(w => w[0] === "PUT").length, 0);
C.uiClick(previousVote, 0);
await settle();
check("a vote from the old window cannot delete a vote as the new account",
    writes.slice(previousWrites).filter(w => w[1].endsWith("/vote")).length, 0);
if (tree(modal) && t().includes("▲")) await click(modal, "▲");
check("the old review cannot be acted on with the other account's vote",
    writes.slice(previousWrites).filter(w => w[1].endsWith("/vote")).length, 0);
gate = null;
release();
await settle(); await settle();
check("switching accounts closes both old windows, even after a late page", [!!tree(modal), !!tree(pendingModal)], [false, false]);
if (tree(pendingModal)) close(pendingModal);
if (tree(modal)) close(modal);
check("switched to account 2: its own login", loggedIn(), true);
check("... and its ReviewDB account fetched right away (no restart, no 4 s wait)", currentRdbUser()?.discordID, "2");
check("... with no \"new reviews\" from the other account's count", toasts.some(x => x[0].includes("new reviews")), false);
const writesBefore = writes.length;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
check("and its token is the one sent", writes.slice(writesBefore).find(w => w[1] === "/users/42/reviews/votes")?.[3], "tok-two");
await click(slotOf("modal:"), "▲");
check("the new account has its own vote", writes.at(-1), ["POST", "/reviews/4/vote", { isUpvote: true }, "tok-two"]);
close(slotOf("modal:"));
// Account 1's ReviewDB account still on its way when you switch to 2: dropped, so 1's admin rights,
// blocks and notices never become 2's.
readyAs("1");
await settle();
check("back on account 1: its ReviewDB account", currentRdbUser()?.discordID, "1");
let releaseUser;
gate = { match: (u, init) => u.pathname === "/api/reviewdb/users" && init.headers?.Authorization === "tok-one", wait: new Promise(r => { releaseUser = r; }) };
const oldAsk = refreshUser();
await settle();
readyAs("2");
await settle();
releaseUser();
gate = null;
await oldAsk;
await settle();
check("the old account's late answer is dropped", [currentRdbUser()?.discordID, currentRdbUser()?.type], ["2", 1]);
check("no \"new reviews\" across the switches", toasts.some(x => x[0].includes("new reviews")), false);
// A block account 1 sent that ReviewDB answers after the switch to 2: it stands for 1 on ReviewDB,
// but it isn't shown as 2's (no success toast, 2's list untouched).
readyAs("1");
await settle();
let releaseBlock;
gate = { match: (u, init) => u.pathname === "/api/reviewdb/blocks" && init.method === "PATCH", wait: new Promise(r => { releaseBlock = r; }) };
toasts.length = 0;
const lateBlock = blockUser("999");
await settle();
readyAs("2");
await settle();
releaseBlock();
gate = null;
const lateBlocked = await lateBlock;
await settle();
check("a block account 1 sent, answered after the switch: not shown as account 2's",
    [currentRdbUser()?.discordID, lateBlocked, isBlocked("999"), toasts.some(x => x[0].includes("Successfully blocked"))], ["2", false, false, false]);
check("... it was sent with account 1's token, and that is logged",
    [writes.filter(w => w[0] === "PATCH" && w[1] === "/blocks" && w[2]?.discordId === "999").map(w => w[3]), logged.some(l => l.includes("finished after an account switch"))], [["tok-one"], true]);
check("a block on the account that sent it is shown", [await blockUser("998"), isBlocked("998")], [true, true]);
// The block list: a load for account 2 still on its way when you switch to 1 is dropped (fetchBlocks
// gives null), and the settings list closes on a switch instead of showing the other account's.
let releaseList;
gate = { match: (u, init) => u.pathname === "/api/reviewdb/blocks" && (init.method ?? "GET") === "GET", wait: new Promise(r => { releaseList = r; }) };
const lateList = fetchBlocks();
await settle();
readyAs("1");
await settle();
releaseList();
gate = null;
check("a block list asked for before the switch: dropped", await lateList, null);
C.settingsExpanded("ReviewDB", true);
await settle();
await clickAccount("Manage Blocked Users");
check("the list open for account 1", accountText().includes("alice"), true);
readyAs("2");
await settle(); await settle();
check("switched to 2: the list closes (not 1's list under 2)", [accountText().includes("alice"), accountText().includes("Manage Blocked Users")], [false, true]);
gate = { match: (u, init) => u.pathname === "/api/reviewdb/blocks" && (init.method ?? "GET") === "GET", wait: new Promise(r => { releaseList = r; }) };
await clickAccount("Manage Blocked Users");
readyAs("1");
await settle();
releaseList();
gate = null;
await settle(); await settle();
check("a list opened on 2, loaded after the switch to 1: not shown", accountText().includes("alice"), false);
C.settingsExpanded("ReviewDB", false);
await DataStore.set("rdb-auth", { 1: { token: "tok-one" } });
readyAs("2");
await settle();
check("an account without a login is logged out, not using another's", loggedIn(), false);

// ---- a token a test build left in settings.json is cleared, not moved (whose it was is unknown)
await DataStore.set("rdb-auth", {});
Plugin.settings.store.token = "legacy-token";
readyAs("1");
await loadToken();
check("legacy setting: emptied, not moved to any account", [await savedToken("1"), Plugin.settings.store.token, loggedIn()], ["", "", false]);

// ---- ReviewDB answers 401 (expired or revoked): the login is forgotten
await DataStore.set("rdb-auth", { 1: { token: "old-token" } });
await loadToken();
apiStatus = 401;
toasts.length = 0;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle(); await settle();
modal = slotOf("modal:");
check("401: token forgotten, logged out, says so", [await savedToken("1"), loggedIn(), toasts.some(x => x[0].includes("login has expired"))], ["", false, true]);
close(modal);
// A 401 for the old token that comes back after a new login doesn't wipe the new one.
await DataStore.set("rdb-auth", { 1: { token: "old-token" } });
await loadToken();
gate = { match: u => u.pathname.endsWith("/votes"), wait: new Promise(r => { release = r; }) };
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
await DataStore.set("rdb-auth", { 1: { token: "new-token" } });
await loadToken();
release();
gate = null;
await settle(); await settle();
check("late 401 for an old token: the new login stays", [await savedToken("1"), loggedIn()], ["new-token", true]);
close(slotOf("modal:"));

// ---- a redirect from ReviewDB is a failure, not followed
apiStatus = 302;
toasts.length = 0;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle(); await settle();
modal = slotOf("modal:");
check("302: a failure toast, still logged in", [toasts.some(x => x[0] === "ReviewDB: Request failed with status 302"), loggedIn()], [true, true]);
close(modal);
apiStatus = 200;

check("the earlier request windows are closed", slotOf("modal:") ?? null, null);
// Phoenix can still have clicks queued when the plugin stops. Let it acknowledge the close later.
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle();
modal = slotOf("modal:");
await writeDraft("text from a stopped window");
const stoppedSubmit = submitClick();
const stoppedVote = nodes(tree(modal)).filter(x => x.click && text(x).trim() === "▲").pop().click;
const writesAtStop = writes.length;
deferClose = true;
Plugin.stop?.();
Plugin.start();
C.uiClick(stoppedSubmit, 0);
C.uiClick(stoppedVote, 0);
await settle(); await settle();
check("stop asks Phoenix to close the active reviews window", closing, [modal.slice("modal:".length)]);
check("old actions cannot write between stop and a delayed close",
    writes.slice(writesAtStop).filter(w => w[0] === "PUT" || w[1].endsWith("/vote")).length, 0);
deferClose = false;
for (const key of closing.splice(0)) globalThis.__native.modalClose(key);
if (tree(modal)) close(modal);

// ---- macOS: fetch can't refuse redirects there, so requests fall back to following them
macFetch = true;
writes.length = 0;
redirects.length = 0;
toasts.length = 0;
C.menuAction("ReviewDB", `user-context|${menu("user-context", "42")[0].id}`);
await settle(); await settle();
check("macOS: the request still goes, with the token, following redirects", [writes.find(w => w[1] === "/users/42/reviews/votes")?.[3], redirects.find(r => r[0] === "/users/42/reviews/votes")?.[1], toasts], ["new-token", "follow", []]);


// Stopping ends the automatic check, even when the previous login is still in memory.
close(slotOf("modal:"));
const enable = on => { enabled = on; C.sync(); };
enable(false);
await DataStore.set("rdb-last-review", { 1: 5 });
rdbMe = { ...rdbMe, lastReviewID: 6 };
toasts.length = 0;
const atStart = fetched.length;
enable(true); enable(false);
await settle(); await settle();
check("no account request after stop during load", [fetched.length - atStart, await seenId("1"), toasts.length], [0, 5, 0]);

// The account reply itself can also be late, including a failed reply.
for (const failed of [false, true]) {
    await DataStore.set("rdb-last-review", { 1: 5 });
    toasts.length = 0;
    usersFail = failed;
    gate = { match: u => u.pathname === "/api/reviewdb/users", wait: new Promise(r => { release = r; }) };
    const start = fetched.length;
    enable(true); await settle();
    check("started one automatic check", fetched.length - start, 1);
    enable(false);
    gate = null; release();
    await settle(); await settle();
    check("a stopped check leaves new reviews unseen", [await seenId("1"), toasts.length], [5, 0]);
}
usersFail = false;
toasts.length = 0;
enable(true); await settle(); await settle();
readyAs("1"); await settle();
check("restart announces the unseen review once", [await seenId("1"), toasts.map(t => t[0])], [6, ["You have new reviews on your profile!"]]);

// An explicit action already under way still has to finish.
await logout();
gate = { match: u => u.pathname === "/api/reviewdb/auth", wait: new Promise(r => { release = r; }) };
const signingIn = login();
await settle();
check("the requested login is still in flight", [loggedIn(), await savedToken("1")], [false, ""]);
enable(false);
gate = null; release();
check("a requested login still saves after stop", [await signingIn, !!await savedToken("1"), loggedIn()], [true, true, true]);
enable(true); await settle();
gate = { match: u => u.pathname.endsWith("/reviews"), wait: new Promise(r => { release = r; }) };
writes.length = 0;
const sending = addReview("42", "still requested"), removing = deleteReview(5);
await settle();
check("both actions are still in flight", writes.length, 0);
enable(false);
gate = null; release();
check("both actions still finish once after stop", [!!await sending, !!await removing, writes.map(w => w[0])], [true, true, ["PUT", "DELETE"]]);
done();
