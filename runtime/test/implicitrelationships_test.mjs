// Node test: ImplicitRelationships and Cinder's UserAffinitiesStore. The store is filled only by its
// own fetch() (GET /users/@me/affinities/v2/users, Vencord's camelCase fields), tied to the account
// generation it was asked in; the plugin lists, in its settings, the people you talk to most who
// aren't friends, blocked, pending, ignored or you, by affinity or by name, a page at a time, with
// Message and Profile. Account switches: the orderings from the #209 review, A->B->A too.
// Run: node runtime/test/implicitrelationships_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map(), toasts = [];
const restCalls = [], navigated = [], opened = [];
let profiles = false;   // whether this Discord opens profiles itself (Linux)
let affinityAnswer = null;   // what GET /users/@me/affinities/v2/users answers: [status, body]
let dmId = "dm6";            // what POST /users/@me/channels answers with
const hold = new Set();      // URLs whose answers wait in `held` until the test releases them
const held = [];             // [url, send]
let now = 1000, unclear = false;
const C = bootCinder({
    now: () => now, changesHeld: () => unclear, pluginEnabled: name => name === "ImplicitRelationships",
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    toast: (text, kind) => { toasts.push([text, kind]); return true; },
    imageMarker: src => `[img:${src}]`,
    navigate: p => { navigated.push(p); return p.startsWith("/channels/") || profiles; },
    openUrl: u => { opened.push(u); return true; },
    rest: (id, method, url, body) => {
        restCalls.push([method, url, body ? JSON.parse(body) : null]);
        let answer;
        if (url.startsWith("/users/@me/affinities/v2/users")) answer = affinityAnswer ?? [500, { message: "no" }];
        else if (url === "/users/7") answer = [200, { id: "7", username: "bob", avatar: "abc" }];
        else if (/^\/users\/\d+$/.test(url)) answer = [404, { message: "Unknown User" }];
        else if (method === "POST" && url === "/users/@me/channels") answer = [200, { id: dmId, type: 1 }];
        else answer = [404, {}];
        const [st, b] = answer;
        const send = () => globalThis.__cinderRestDone(id, st, JSON.stringify(b), st === 200 ? "" : `HTTP ${st}`);
        if (hold.has(url)) held.push([url, send]); else setImmediate(send);
        return true;
    },
});
const [{ default: Plugin, implicitAffinities, sortImplicit, openDm, PAGE }, { renderAll }, { UserAffinitiesStore }, { accountGeneration }] =
    await bundle(["plugins/implicitRelationships/index.tsx", "cinder/ui", "@webpack/common", "cinder/stores"]);
C.sync();
const release = url => { for (let i = held.length - 1; i >= 0; i--) if (held[i][0] === url) { held[i][1](); held.splice(i, 1); } };
// Account A ("1"): 2 a friend, 3 blocked, 4 an incoming request, 9 ignored (no other relationship);
// 5 and 6 known users, 5 with a DM; 7 and 8 not known (7 exists, 8 doesn't).
const readyA = () => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    users: [{ id: "5", username: "eve", global_name: "Eve" }, { id: "6", username: "frank" }],
    relationships: [{ id: "2", type: 1, user: { id: "2", username: "pal" } }, { id: "3", type: 2, user: { id: "3", username: "blocked" } },
        { id: "4", type: 3, user: { id: "4", username: "asker" } }, { id: "9", type: 0, user_ignored: true }],
    private_channels: [{ id: "dm5", type: 1, recipient_ids: ["5"] }],
    guilds: [],
} }));
// Account B ("20"): no relationships, no DMs.
const readyB = () => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "20", username: "bea" }, users: [], relationships: [], private_channels: [], guilds: [] } }));
readyA();
const aff = (id, rank, extra = {}) => ({ other_user_id: id, user_segment: "HFU_MAU", other_user_segment: "NON_MAU", is_friend: id === "2", dm_probability: 0.5, dm_rank: rank,
    vc_probability: 0.1, vc_rank: rank, server_message_probability: 0.4, server_message_rank: rank, communication_probability: 1 / rank, communication_rank: rank, ...extra });
const bodyA = { user_affinities: [aff("2", 1), aff("3", 7), aff("4", 8), aff("5", 3), aff("6", 2), aff("7", 4), aff("8", 5), aff("1", 6), aff("9", 9)] };
const bodyB = { user_affinities: [aff("30", 1), aff("31", 2)] };

// Time goes by meanwhile: people are looked up half a second apart (cinder/lookups.js).
const settle = async () => { for (let i = 0; i < 10; i++) { await new Promise(r => setImmediate(r)); now += 100; C.tick(); } renderAll(); };
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const panel = () => JSON.parse(uiSlots.get("setting:ImplicitRelationships:list") || "null");
const panelText = () => text(panel());
// A row: avatar, name, rank, Message, Profile. Read as "name#rank".
const rowNodes = () => nodes(panel()).filter(x => x.dir === "row" && x.c?.length > 1 && x.c.some(c => text(c) === "Message"));
const rows = () => rowNodes().map(r => r.c.filter(c => c.t === "text").map(c => c.s).join(""));
const avatars = () => rowNodes().map(r => text(r.c[0]));
const clickId = (label, nth = 0) => {
    const hits = nodes(panel()).filter(x => x.click && text(x).trim().startsWith(label));
    if (!hits[nth]) throw new Error(`no "${label}" in the panel: ${panelText()}`);
    return hits[nth].click;
};
const click = async (label, nth = 0) => {
    C.uiClick(clickId(label, nth), 0); await settle(); await settle();
};
const lookups = () => restCalls.filter(c => /^\/users\/\d+$/.test(c[1])).map(c => c[1]);
// Until no more requests go out (lookups run one after another).
const settleAll = async () => {
    for (let i = 0; i < PAGE + 10; i++) {
        const before = restCalls.length;
        await settle(); await settle();
        if (before === restCalls.length) return;
    }
    throw new Error("relationship lookups did not settle");
};
const open = async () => { C.settingsExpanded("ImplicitRelationships", true); await settle(); await settle(); };
const close = () => C.settingsExpanded("ImplicitRelationships", false);

check("the description says where the list is", Plugin.description.includes("settings"), true);

// ---- nothing loaded and Discord can't be asked: says so, with Retry; Retry loads it
check("nothing yet: empty, should fetch", [UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.shouldFetch(), UserAffinitiesStore.getState().lastFetched], [0, true, 0]);
await open();
check("affinities can't be loaded: says so, with Retry", [panelText().includes("Couldn't load your affinities"), panelText().includes("Retry")], [true, true]);
check("... after one request", restCalls.map(c => c[1]), ["/users/@me/affinities/v2/users"]);
check("still empty, should still fetch, not fetching", [UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.shouldFetch(), UserAffinitiesStore.isFetching()], [0, true, false]);
affinityAnswer = [200, { user_affinities: [aff("5", 1)] }];
const oldRetry = clickId("Retry");
await click("Retry");
check("Retry: loaded", [panelText().startsWith("Implicit — 1"), rows()], [true, ["Eve#1"]]);
check("the first row has new actions", [clickId("Message"), clickId("Profile")].includes(oldRetry), false);
const afterRetry = [restCalls.length, navigated.length, opened.length];
C.uiClick(oldRetry, 0);
await settle(); await settle();
check("a second Retry click cannot open the first DM", [restCalls.length, navigated.length, opened.length], afterRetry);
close();
restCalls.length = 0;

// ---- the store
let changes = 0;
UserAffinitiesStore.addChangeListener(() => changes++);
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 200, JSON.stringify(bodyA));
check("Phoenix's own answer isn't read (it can't be told from one asked before a switch)", [UserAffinitiesStore.getUserAffinities().map(a => a.otherUserId), changes], [["5"], 0]);
affinityAnswer = [200, { something: "else" }];
check("an answer without the list: false, the store as it was", [await UserAffinitiesStore.fetch(true), UserAffinitiesStore.getUserAffinities().map(a => a.otherUserId), changes], [false, ["5"], 0]);
affinityAnswer = [200, bodyA];
check("fetch fills it", await UserAffinitiesStore.fetch(true), true);
check("... with Vencord's fields", UserAffinitiesStore.getUserAffinity("5"), {
    otherUserId: "5", userSegment: "HFU_MAU", otherUserSegment: "NON_MAU", isFriend: false, dmProbability: 0.5, dmRank: 3,
    vcProbability: 0.1, vcRank: 3, serverMessageProbability: 0.4, serverMessageRank: 3, communicationProbability: 1 / 3, communicationRank: 3 });
check("... replacing the old answer, a change emitted, fresh", [UserAffinitiesStore.getUserAffinitiesMap().size, changes, UserAffinitiesStore.shouldFetch()], [9, 1, false]);
check("compare: the higher communication probability first, unknown last", ["99", "5", "6"].sort(UserAffinitiesStore.compare), ["6", "5", "99"]);
restCalls.length = 0;
check("a fresh store isn't fetched again", [await UserAffinitiesStore.fetch(), restCalls.length], [true, 0]);

// ---- who counts as implicit
check("implicit: not friends, blocked, pending, ignored or you", implicitAffinities().map(a => a.otherUserId).sort(), ["5", "6", "7", "8"]);
check("sorted by affinity: closest first", sortImplicit(implicitAffinities(), true, new Map()).map(a => a.otherUserId), ["6", "5", "7", "8"]);
check("sorted by name: unknown names last", sortImplicit(implicitAffinities(), false, new Map([["7", { username: "bob" }]])).map(a => a.otherUserId), ["7", "5", "6", "8"]);

// ---- the settings list
await open();
check("the list: header with the count, closest first", [panelText().startsWith("Implicit — 4"), rows()], [true, ["frank#2", "Eve#3", "bob#4", "Unknown user#5"]]);
check("users Cinder hadn't seen are looked up once each over REST (7 found, 8 not)", lookups(), ["/users/7", "/users/8"]);
await settle();
check("... and not again on the next renders", lookups().length, 2);
const dflt = id => `[img:https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png]`;
check("avatars: the user's, else Discord's default for the id", avatars(), [dflt("6"), dflt("5"), "[img:https://cdn.discordapp.com/avatars/7/abc.png?size=32]", dflt("8")]);
await click("Message", 1);
check("Message with a DM already open: that DM, nothing created", [navigated.at(-1), restCalls.some(c => c[0] === "POST")], ["/channels/@me/dm5", false]);
await click("Message", 0);
check("Message without one: created as Discord's button does, then opened",
    [restCalls.filter(c => c[0] === "POST").map(c => [c[1], c[2]]), navigated.at(-1)], [[["/users/@me/channels", { recipients: ["6"] }]], "/channels/@me/dm6"]);
await click("Profile", 0);
check("Profile opens the user's page", opened.at(-1), "https://discord.com/users/6");
const staleRow = [clickId("Message"), clickId("Profile")];
await settle();
check("a redraw alone keeps the row actions", [clickId("Message"), clickId("Profile")], staleRow);
profiles = true;
const inBrowser = opened.length;
await click("Profile", 0);
check("... in Discord where that can be", [navigated.at(-1), opened.length], ["/users/6", inBrowser]);
profiles = false;
Plugin.settings.store.sortByAffinity = false;
await settle();
check("sort by name instead", rows(), ["bob#4", "Eve#3", "frank#2", "Unknown user#5"]);
const actions = () => [restCalls.length, navigated.length, opened.length];
const beforeSortClicks = actions();
for (const id of staleRow) C.uiClick(id, 0);
await settle(); await settle();
check("old clicks cannot act on the replacement row", actions(), beforeSortClicks);
await click("Profile", 0);
check("a new click opens the person now in that row", opened.at(-1), "https://discord.com/users/7");
Plugin.settings.store.sortByAffinity = true;
close();

// ---- many: a page at a time
affinityAnswer = [200, { user_affinities: Array.from({ length: PAGE + 5 }, (_, i) => aff(String(100 + i), i + 1)) }];
await UserAffinitiesStore.fetch(true);
restCalls.length = 0;
await open();
check(`${PAGE + 5} implicit: the first ${PAGE} shown, Show more for the rest`, [rows().length, panelText().includes("Show more (5)")], [PAGE, true]);
await settleAll();
check(`... one after another, only those ${PAGE}`, lookups().length, PAGE);
await click("Show more");
check("Show more: all of them", [rows().length, panelText().includes("Show more")], [PAGE + 5, false]);
close();

// ---- nothing implicit
affinityAnswer = [200, { user_affinities: [aff("2", 1), aff("3", 2), aff("9", 3)] }];
await UserAffinitiesStore.fetch(true);
await open();
check("everyone close is a friend, blocked or ignored: says so", panelText().startsWith("No implicit relationships"), true);
close();

// ==== account switches (the #209 review's orderings) ====
affinityAnswer = [200, bodyA];
await UserAffinitiesStore.fetch(true);
readyA();
check("a READY of the same account keeps them", [UserAffinitiesStore.getUserAffinities().length, accountGeneration()], [9, 0]);

// 1. A -> B, then A's late answer to one of Phoenix's own requests: not B's.
readyB();
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 200, JSON.stringify(bodyA));
check("1. A -> B: A's dropped; a late answer to Phoenix's own request isn't B's; B should fetch",
    [UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.getState().lastFetched, UserAffinitiesStore.shouldFetch()], [0, 0, true]);

// 2. A's fetch on its way, switch to B, fetch again: B gets its own request; A's answer is dropped
//    and its end doesn't clear B's request.
readyA();
hold.add("/users/@me/affinities/v2/users");
restCalls.length = 0;
affinityAnswer = [200, bodyA];
const fetchA = UserAffinitiesStore.fetch(true);
readyB();
affinityAnswer = [200, bodyB];
const fetchB = UserAffinitiesStore.fetch();
check("2. after the switch, fetch() isn't A's request: B's own is sent", [fetchB !== fetchA, restCalls.filter(c => c[1].startsWith("/users/@me/aff")).length, UserAffinitiesStore.isFetching()], [true, 2, true]);
held[0][1](); held.splice(0, 1);   // A's answer lands
check("... A's answer: dropped (false), the store still empty", [await fetchA, UserAffinitiesStore.getUserAffinities().length], [false, 0]);
check("... and B's request is still on its way (A's end didn't clear it)", [UserAffinitiesStore.isFetching(), UserAffinitiesStore.fetch() === fetchB], [true, true]);
release("/users/@me/affinities/v2/users");
hold.clear();
check("... B's answer is B's", [await fetchB, UserAffinitiesStore.getUserAffinities().map(a => a.otherUserId)], [true, ["30", "31"]]);

// 2b. An open panel reloads for the new account.
readyA();
affinityAnswer = [200, bodyA];
await open();
await settleAll();
check("2b. the panel open as A", rows(), ["frank#2", "Eve#3", "bob#4", "Unknown user#5"]);
affinityAnswer = [200, bodyB];
readyB();
await settle(); await settle(); await settle();
check("... switch to B: the panel loads and shows B's list", [panelText().startsWith("Implicit — 2"), rows()], [true, ["Unknown user#1", "Unknown user#2"]]);
close();

// 3. Lookups and a DM open started as A, released after a switch: nothing of A's under B. (Users 40
// and 41: not looked up before, UserUtils keeps answers 10 minutes.)
readyA();
affinityAnswer = [200, { user_affinities: [aff("40", 1), aff("41", 2)] }];
await UserAffinitiesStore.fetch(true);
hold.add("/users/40");
restCalls.length = 0;
await open();
check("3. A's lookups: /users/40 on its way, /users/41 queued after it", lookups(), ["/users/40"]);
hold.add("/users/@me/channels");
dmId = "dmA";
const dm = openDm("6");
await settle();
check("... A's DM creation on its way", restCalls.filter(c => c[0] === "POST").length, 1);
affinityAnswer = [200, bodyB];
const navBefore = navigated.length, toastsBefore = toasts.length;
readyB();
release("/users/40"); release("/users/@me/channels"); hold.clear();
await dm;
await settle(); await settle(); await settle();
check("... after the switch: /users/41 never asked for", lookups().includes("/users/41"), false);
check("... A's DM not opened under B, no toast", [navigated.length - navBefore, toasts.length - toastsBefore], [0, 0]);
check("... the panel shows B's list", rows(), ["Unknown user#1", "Unknown user#2"]);

// 3b. B -> A again: A's list, looked up afresh, Message works for A.
affinityAnswer = [200, bodyA];
restCalls.length = 0;
readyA();
await settleAll();
check("3b. B -> A: A's list again, its users found", rows(), ["frank#2", "Eve#3", "bob#4", "Unknown user#5"]);
dmId = "dm6";
await click("Message", 0);
check("... Message works for A", navigated.at(-1), "/channels/@me/dm6");
check("three switches: generation 3", accountGeneration() >= 3, true);
const oldView = [clickId("Message"), clickId("Profile")];
unclear = true;
C.accountsChanged();
unclear = false;
C.accountsChanged();
await settleAll();
const beforeOldView = actions();
for (const id of oldView) C.uiClick(id, 0);
await settle(); await settle();
check("unchanged rows after a pause reject a previous view's clicks", actions(), beforeOldView);
unclear = true;
C.accountsChanged();
await settle();
check("a second account hides the open list", [rows(), panelText().includes("active account")], [[], true]);
const beforePause = [navigated.length, restCalls.length];
await openDm("5");
await openDm("6");
check("neither existing nor new DMs open during uncertainty", [navigated.length, restCalls.length], beforePause);
unclear = false;
C.accountsChanged();
await settle(); await settle();
check("the panel recovers when the login is confirmed", rows().length, 4);
hold.add("/users/@me/channels");
const beforeClose = navigated.length;
await click("Message", 0);
check("a new DM waits for its answer", held.length, 1);
close();
release("/users/@me/channels");
hold.clear();
await settle();
check("a closed panel cannot navigate", navigated.length, beforeClose);
affinityAnswer = [200, { user_affinities: [aff("51", 1), aff("52", 2)] }];
await UserAffinitiesStore.fetch(true);
hold.add("/users/51");
await open();
check("the first name is pending", held.length, 1);
unclear = true;
C.accountsChanged();
unclear = false;
C.accountsChanged();
hold.clear();
release("/users/51");
await settle(); await settle(); await settle();
check("a pause between renders still recovers both names", rows(), ["Unknown user#1", "Unknown user#2"]);
close();
done();
