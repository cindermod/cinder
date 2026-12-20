// Node test: ImplicitRelationships and Cinder's UserAffinitiesStore. The store is filled from
// Phoenix's own GET /users/@me/affinities/v2/users (Vencord's camelCase fields) or fetched on
// demand; the plugin lists, in its settings, the people you talk to most who aren't friends,
// blocked, pending or you, by affinity or by name, a page at a time, with Message and Profile.
// Run: node runtime/test/implicitrelationships_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), uiSlots = new Map(), toasts = [];
const restCalls = [], navigated = [], opened = [];
let affinityAnswer = null;
let held = null;             // when an array: affinity answers wait here until the test sends them   // what GET /users/@me/affinities/v2/users answers: [status, body]
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json),
    toast: (text, kind) => { toasts.push([text, kind]); return true; },
    imageMarker: src => `[img:${src}]`,
    navigate: p => { navigated.push(p); return true; },
    openUrl: u => { opened.push(u); return true; },
    rest: (id, method, url, body) => {
        restCalls.push([method, url, body ? JSON.parse(body) : null]);
        const done = (st, b, err) => setImmediate(() => globalThis.__cinderRestDone(id, st, JSON.stringify(b), err));
        if (url.startsWith("/users/@me/affinities/v2/users")) {
            const [st, b] = affinityAnswer ?? [500, { message: "no" }];
            if (held) held.push(() => done(st, b, st === 200 ? "" : `HTTP ${st}`));
            else done(st, b, st === 200 ? "" : `HTTP ${st}`);
        } else if (url === "/users/7") done(200, { id: "7", username: "bob", avatar: "abc" });
        else if (/^\/users\/\d+$/.test(url)) done(404, { message: "Unknown User" }, "HTTP 404");
        else if (method === "POST" && url === "/users/@me/channels") done(200, { id: "dm6", type: 1, recipients: [{ id: "6", username: "frank" }] });
        else done(404, {}, "HTTP 404");
        return true;
    },
});
const [{ default: Plugin, implicitAffinities, sortImplicit, PAGE }, { renderAll }, { UserAffinitiesStore, openUserProfile }] =
    await bundle(["plugins/implicitRelationships/index.tsx", "cinder/ui", "@webpack/common"]);
C.sync();
// Me "1"; 2 a friend, 3 blocked, 4 an incoming request; 5 and 6 known users, 5 with a DM; 7 and 8
// not known (7 exists, 8 doesn't).
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    users: [{ id: "5", username: "eve", global_name: "Eve" }, { id: "6", username: "frank" }],
    relationships: [{ id: "2", type: 1, user: { id: "2", username: "pal" } }, { id: "3", type: 2, user: { id: "3", username: "blocked" } }, { id: "4", type: 3, user: { id: "4", username: "asker" } }],
    private_channels: [{ id: "dm5", type: 1, recipient_ids: ["5"] }],
    guilds: [],
} }));
const aff = (id, rank, extra = {}) => ({ other_user_id: id, user_segment: "HFU_MAU", other_user_segment: "NON_MAU", is_friend: id === "2", dm_probability: 0.5, dm_rank: rank,
    vc_probability: 0.1, vc_rank: rank, server_message_probability: 0.4, server_message_rank: rank, communication_probability: 1 / rank, communication_rank: rank, ...extra });
const body = { user_affinities: [aff("2", 1), aff("3", 7), aff("4", 8), aff("5", 3), aff("6", 2), aff("7", 4), aff("8", 5), aff("1", 6)] };

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); renderAll(); };
const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const panel = () => JSON.parse(uiSlots.get("setting:ImplicitRelationships:list") || "null");
const panelText = () => text(panel());
// A row: avatar, name, rank, Message, Profile. Read as "name#rank".
const rowNodes = () => nodes(panel()).filter(x => x.dir === "row" && x.c?.some(c => text(c) === "Message"));
const rows = () => rowNodes().map(r => r.c.filter(c => c.t === "text").map(c => c.s).join(""));
const avatars = () => rowNodes().map(r => text(r.c[0]));
const click = async (label, nth = 0) => {
    const hits = nodes(panel()).filter(x => x.click && text(x).trim().startsWith(label));
    if (!hits[nth]) throw new Error(`no "${label}" in the panel: ${panelText()}`);
    C.uiClick(hits[nth].click, 0); await settle(); await settle();
};

// ---- the store, from Phoenix's own request
check("nothing yet: empty, should fetch", [UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.shouldFetch(), UserAffinitiesStore.getState().lastFetched], [0, true, 0]);

// ---- nothing loaded and Discord can't be asked: says so, with Retry; Retry loads it
C.settingsExpanded("ImplicitRelationships", true);
await settle(); await settle();
check("affinities can't be loaded: says so, with Retry", [panelText().includes("Couldn't load your affinities"), panelText().includes("Retry")], [true, true]);
check("... after one request", restCalls.map(c => c[1]), ["/users/@me/affinities/v2/users"]);
check("still empty, should still fetch, not fetching", [UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.shouldFetch(), UserAffinitiesStore.isFetching()], [0, true, false]);
affinityAnswer = [200, { user_affinities: [aff("5", 1)] }];
await click("Retry");
check("Retry: loaded", [panelText().startsWith("Implicit — 1"), rows()], [true, ["Eve#1"]]);
C.settingsExpanded("ImplicitRelationships", false);
affinityAnswer = null;
restCalls.length = 0;

let changes = 0;
UserAffinitiesStore.addChangeListener(() => changes++);
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 500, JSON.stringify({ message: "oops" }));
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 200, JSON.stringify({ something: "else" }));
check("an error answer, or one without the list, leaves the store as it was", [UserAffinitiesStore.getUserAffinities().map(a => a.otherUserId), changes], [["5"], 0]);
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 200, JSON.stringify(body));
check("Phoenix's own answer fills it, with Vencord's fields", UserAffinitiesStore.getUserAffinity("5"), {
    otherUserId: "5", userSegment: "HFU_MAU", otherUserSegment: "NON_MAU", isFriend: false, dmProbability: 0.5, dmRank: 3,
    vcProbability: 0.1, vcRank: 3, serverMessageProbability: 0.4, serverMessageRank: 3, communicationProbability: 1 / 3, communicationRank: 3 });
check("... replacing the old answer, a change emitted, fresh", [UserAffinitiesStore.getUserAffinitiesMap().size, changes, UserAffinitiesStore.shouldFetch()], [8, 1, false]);
check("compare: the higher communication probability first, unknown last", ["9", "5", "6"].sort(UserAffinitiesStore.compare), ["6", "5", "9"]);
check("a fresh store isn't fetched again", [await UserAffinitiesStore.fetch(), restCalls.length], [true, 0]);

// ---- who counts as implicit
check("implicit: not friends, blocked, pending or you", implicitAffinities().map(a => a.otherUserId).sort(), ["5", "6", "7", "8"]);
check("sorted by affinity: closest first", sortImplicit(implicitAffinities(), true, new Map()).map(a => a.otherUserId), ["6", "5", "7", "8"]);
check("sorted by name: unknown names last", sortImplicit(implicitAffinities(), false, new Map([["7", { username: "bob" }]])).map(a => a.otherUserId), ["7", "5", "6", "8"]);

// ---- the settings list
C.settingsExpanded("ImplicitRelationships", true);
await settle(); await settle();
check("the list: header with the count, closest first", [panelText().startsWith("Implicit — 4"), rows()], [true, ["frank#2", "Eve#3", "bob#4", "Unknown user#5"]]);
check("users Cinder hadn't seen are looked up once each over REST (7 found, 8 not)",
    restCalls.filter(c => /^\/users\/\d+$/.test(c[1])).map(c => c[1]), ["/users/7", "/users/8"]);
await settle();
check("... and not again on the next renders", restCalls.filter(c => /^\/users\/\d+$/.test(c[1])).length, 2);
const dflt = id => `[img:https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png]`;
check("avatars: the user's, else Discord's default for the id", avatars(), [dflt("6"), dflt("5"), "[img:https://cdn.discordapp.com/avatars/7/abc.png?size=32]", dflt("8")]);
await click("Message", 1);
check("Message with a DM already open: that DM, nothing created", [navigated.at(-1), restCalls.some(c => c[0] === "POST")], ["/channels/@me/dm5", false]);
await click("Message", 0);
check("Message without one: created as Discord's button does, then opened",
    [restCalls.filter(c => c[0] === "POST").map(c => [c[1], c[2]]), navigated.at(-1)], [[["/users/@me/channels", { recipients: ["6"] }]], "/channels/@me/dm6"]);
await click("Profile", 0);
check("Profile opens the user's page", opened.at(-1), "https://discord.com/users/6");
Plugin.settings.store.sortByAffinity = false;
await settle();
check("sort by name instead", rows(), ["bob#4", "Eve#3", "frank#2", "Unknown user#5"]);
Plugin.settings.store.sortByAffinity = true;
C.settingsExpanded("ImplicitRelationships", false);

// ---- many: a page at a time
const many = { user_affinities: Array.from({ length: PAGE + 5 }, (_, i) => aff(String(100 + i), i + 1)) };
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 200, JSON.stringify(many));
restCalls.length = 0;
C.settingsExpanded("ImplicitRelationships", true);
await settle(); await settle();
check(`${PAGE + 5} implicit: the first ${PAGE} shown, Show more for the rest`, [rows().length, panelText().includes("Show more (5)")], [PAGE, true]);
for (let n = -1; n !== restCalls.length;) { n = restCalls.length; await settle(); await settle(); }
check(`... one after another, only those ${PAGE}`, restCalls.filter(c => /^\/users\/\d+$/.test(c[1])).length, PAGE);
await click("Show more");
check("Show more: all of them", [rows().length, panelText().includes("Show more")], [PAGE + 5, false]);
C.settingsExpanded("ImplicitRelationships", false);

// ---- nothing implicit
C.http("res:GET /users/@me/affinities/v2/users", "/users/@me/affinities/v2/users", 200, JSON.stringify({ user_affinities: [aff("2", 1), aff("3", 2)] }));
C.settingsExpanded("ImplicitRelationships", true);
await settle(); await settle();
check("everyone close is a friend or blocked: says so", panelText().startsWith("No implicit relationships"), true);
C.settingsExpanded("ImplicitRelationships", false);

// ---- another account: its READY drops the old account's affinities; a late answer is dropped too
const readyAs = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "u" + id }, users: [], relationships: [], private_channels: [], guilds: [] } }));
readyAs("1");
check("a READY of the same account keeps them", UserAffinitiesStore.getUserAffinities().length, 2);
changes = 0;
readyAs("99");
check("another account's READY drops them, a change emitted, should fetch", [UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.getState().lastFetched, UserAffinitiesStore.shouldFetch(), changes], [0, 0, true, 1]);
held = [];
affinityAnswer = [200, body];
const late = UserAffinitiesStore.fetch(true);
check("asked once while on its way", [UserAffinitiesStore.isFetching(), UserAffinitiesStore.fetch(true) === late], [true, true]);
readyAs("1");
held.forEach(f => f()); held = null;
check("an answer asked for as one account, landing after a switch: dropped", [await late, UserAffinitiesStore.getUserAffinities().length, UserAffinitiesStore.isFetching()], [false, 0, false]);
check("... and an answer for the account now in is kept", [await UserAffinitiesStore.fetch(), UserAffinitiesStore.getUserAffinities().length], [true, 8]);
done();
