// Node test: NoBlockedMessages through the real cinder.js and stores. Blocked users' messages (and
// ignored users', by default) are taken out of history pages Phoenix loads over HTTP (logged for a
// full page, which then comes back short), and out of the gateway as they arrive when
// "ignoreMessages" is on. While anyone is blocked, older pages are asked for at twice their size
// (httpUrl) and given back at the size Phoenix asked for. Doubled pages go the way core/http.cpp
// sends them: the response handler gets the URL that was sent (limit=100) as path and Phoenix's as
// askedPath, and the native cut (core/json_head.h) runs on what it returns.
// Run: node runtime/test/noblockedmessages_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), logs = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, log: (lvl, msg) => logs.push(String(msg)),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin } = await bundle("plugins/noBlockedMessages/index.ts");
const { addHttpInterceptor } = await bundle("js/@api/Http.js");
C.sync();

// Me ("1"); "5" blocked, "6" ignored, "7" a friend.
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    relationships: [{ id: "5", type: 2 }, { id: "6", type: 0, user_ignored: true }, { id: "7", type: 1 }],
    guilds: [], private_channels: [],
} }));
const m = (id, author) => ({ id, channel_id: "c1", type: 0, content: `m${id}`, author: { id: author, username: `u${author}` } });
// A history page, newest first, as Discord sends it: what Phoenix gets ("same" when untouched).
const page = (msgs, limit = 50) => {
    const r = C.http("res:GET /channels/:id/messages", `/channels/c1/messages?limit=${limit}`, 200, JSON.stringify(msgs));
    return r ? JSON.parse(r).map(x => x.id) : "same";
};
const live = author => C.intercept("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: m("900", author) })) || "kept";

check("history: blocked and ignored users' messages taken out, the rest in order",
    page([m("106", "7"), m("105", "5"), m("104", "1"), m("103", "6"), m("102", "5"), m("101", "7")]), ["106", "104", "101"]);
const full = Array.from({ length: 50 }, (_, i) => m(String(200 + i), i % 10 === 3 ? "5" : "7"));
const notBlocked = list => list.filter(x => x.author.id !== "5").map(x => x.id);
const fullLogs = () => logs.filter(l => /filtered \d+ from a full page/.test(l));
check("history: a full page of 100 (not doubled) is filtered too, and that is logged (a short page may end scrolling up)",
    [page([...full, ...full], 100).length, fullLogs()], [90, ["[NoBlockedMessages] filtered 10 from a full page"]]);
logs.length = 0;
// Not doubled (Linux and macOS rewrite no URLs): a full page of 50 that comes back short is logged.
check("history: not doubled, a full 50 back short: logged", [page(full).length, fullLogs().length], [45, 1]);
logs.length = 0;
C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify(full));
check("history: no limit in the path: Discord's 50", fullLogs().length, 1);
check("history: nothing to take out: untouched", page([m("102", "7"), m("101", "1")]), "same");
check("history: a page of only blocked messages comes back empty", page([m("102", "5"), m("101", "5")]), []);
check("history: an error body is left alone", C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 403, JSON.stringify({ message: "Missing Access", code: 50001 })), "");
check("live: blocked and ignored dropped (ignoreMessages on, Cinder's default)", [live("5"), live("6"), live("7")], ["DROP", "DROP", "kept"]);
check("shouldIgnoreMessage, as Vencord's (QuickReply uses it)", [Plugin.shouldIgnoreMessage(m("1", "5")), Plugin.shouldIgnoreMessage(m("1", "7")), Plugin.shouldIgnoreMessage({})], [true, false, false]);

// ---- older pages asked for at twice their size, given back at the size asked for
// What the url hook sends instead ("" when unchanged), as only the query part.
const query = p => { const u = C.http("url:GET /channels/:id/messages", p, 0, ""); return u ? u.slice(u.indexOf("?") + 1) : ""; };
check("older pages: limit doubled (before, or the newest page)", [query("/channels/c1/messages?limit=50&before=99"), query("/channels/c1/messages?limit=50"), query("/channels/c1/messages?limit=30")],
    ["limit=100&before=99", "limit=100", "limit=60"]);
check("never past Discord's 100; no limit key: left alone", [query("/channels/c1/messages?limit=80"), query("/channels/c1/messages?limit=100"), query("/channels/c1/messages")],
    ["limit=100", "", ""]);
check("pages after a message doubled too; around a message: left alone", [query("/channels/c1/messages?limit=50&after=5"), query("/channels/c1/messages?limit=50&around=5")], ["limit=100&after=5", ""]);
// A page Phoenix asks for, the way it goes on Windows: the url hook (maybe a bigger limit), the
// response handler with the sent URL and Phoenix's (askedPath), then core/http.cpp's cut back to
// the limit asked for. What Phoenix gets, as ids.
const handlerSaw = [];
Plugin.httpResponse["GET /channels/:id/messages"] = (orig => function (body, req) { handlerSaw.push([req.path, req.askedPath]); return orig.call(this, body, req); })(Plugin.httpResponse["GET /channels/:id/messages"]);
const limitIn = p => +(new URLSearchParams(p.split("?")[1] ?? "").get("limit") ?? 0);
function roundTrip(asked, msgs) {
    const sent = C.http("url:GET /channels/:id/messages", asked, 0, "") || asked;
    const res = C.http("res:GET /channels/:id/messages", sent, 200, JSON.stringify(msgs), sent === asked ? "" : asked);
    let out = res ? JSON.parse(res) : msgs;
    const from = limitIn(asked), to = limitIn(sent);
    // json_array_cut: the first items, or the last for a page after a message (core/http.cpp)
    if (sent !== asked && from && to > from && out.length > from) out = /[?&]after=/.test(asked) ? out.slice(-from) : out.slice(0, from);
    return out.map(x => x.id);
}
const big = Array.from({ length: 100 }, (_, i) => m(String(1000 - i), i % 10 === 3 ? "5" : "7"));   // newest first, 10 blocked
logs.length = 0;
handlerSaw.length = 0;
check("a doubled page comes back full: the newest 50 not blocked, in order",
    roundTrip("/channels/c1/messages?limit=50&before=1001", big), notBlocked(big).slice(0, 50));
check("the handler sees the sent URL as path and Phoenix's as askedPath",
    handlerSaw, [["/channels/c1/messages?limit=100&before=1001", "/channels/c1/messages?limit=50&before=1001"]]);
check("and nothing logged (not short)", fullLogs().length, 0);
const mostlyBlocked = Array.from({ length: 100 }, (_, i) => m(String(2000 - i), i % 4 ? "5" : "7"));
check("more than half of a doubled page blocked: short (25), and logged once", [roundTrip("/channels/c1/messages?limit=50", mostlyBlocked).length, fullLogs().length], [25, 1]);
logs.length = 0;
// limit=50 was fetched as 100: 60 back is the start of the channel, not a full page.
check("a doubled page's 60 is the channel's start: all of it filtered, cut to 50, no log",
    [roundTrip("/channels/c1/messages?limit=50", big.slice(0, 60)), fullLogs().length], [notBlocked(big.slice(0, 60)).slice(0, 50), 0]);
check("a doubled page of 10 that came back 20: 10, no log",
    [roundTrip("/channels/c1/messages?limit=10", big.slice(0, 20)).length, fullLogs().length], [10, 0]);
// A page after a message (newer messages after a jump), newest first: doubled, filtered, and the
// oldest 50 kept, the ones right after the message, so it isn't short and scrolling down goes on.
logs.length = 0;
check("an after page: doubled, the 50 right after the message kept (the oldest, at the end)",
    roundTrip("/channels/c1/messages?limit=50&after=5", big), notBlocked(big).slice(-50));
check("... not short, nothing logged", fullLogs().length, 0);
check("an around page: only filtered, not doubled or cut", roundTrip("/channels/c1/messages?limit=50&around=5", big).length, 90);
check("not doubled: no limit in the path, 100 back: only filtered", roundTrip("/channels/c1/messages", big).length, 90);
check("not doubled: limit=100: only filtered", roundTrip("/channels/c1/messages?limit=100&before=5", big).length, 90);
// Without a URL change, askedPath is the path itself.
handlerSaw.length = 0;
roundTrip("/channels/c1/messages?limit=100&before=5", big);
check("askedPath is path when nothing was rewritten", handlerSaw, [["/channels/c1/messages?limit=100&before=5", "/channels/c1/messages?limit=100&before=5"]]);
// addHttpInterceptor: an unknown kind (or a prototype key) throws instead of becoming a request hook.
for (const kind of ["qeury", "toString", "constructor"]) {
    let threw = "";
    try { addHttpInterceptor(kind, "GET /x", () => { }); } catch (e) { threw = e.message; }
    check(`addHttpInterceptor(${JSON.stringify(kind)}) throws`, threw.includes("unknown kind"), true);
}

Plugin.settings.store.applyToIgnoredUsers = false;
check("ignored users kept when \"apply to ignored\" is off, blocked still out",
    [page([m("103", "6"), m("102", "5"), m("101", "7")]), live("6"), live("5")], [["103", "101"], "kept", "DROP"]);
Plugin.settings.store.ignoreMessages = false;
check("ignoreMessages off: live messages kept, history still filtered (Vencord always hides them)", [live("5"), page([m("102", "5"), m("101", "7")])], ["kept", ["101"]]);

// nobody blocked or ignored: pages at the size Phoenix asks for
C.flux("RELATIONSHIP_REMOVE", JSON.stringify({ op: 0, t: "RELATIONSHIP_REMOVE", d: { id: "5", type: 2 } }));
check("nobody blocked (ignored ones don't count with the setting off): no doubling", query("/channels/c1/messages?limit=50"), "");
Plugin.settings.store.applyToIgnoredUsers = true;
check("an ignored user counts again with the setting on", query("/channels/c1/messages?limit=50"), "limit=100");

done();
