// The time and the name on messages in Discord's React Native client (runtime/host/react-native/lib/rows.js,
// text.messageHeader.js, text.authorName.js), with plugins from their normal files.
import { makeFilter } from "../host/gateway.mjs";
import { readFileSync } from "node:fs";
import { startPhone } from "./phone.mjs";
import { makeChat, message, N, R } from "./phone_chat.mjs";
import { others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const TIME = "Today at 1:00";
const start = async (options = {}, chatOptions) => {
    const chat = makeChat(chatOptions);
    const p = await startPhone({ reads: true, system: others({ "text.memberRow": {} }), ...options, discord: chat.files });
    p.asks = [];
    const from = p.host.from;
    p.host.from = (...a) => { p.asks.push([a[1], a[2], a[3]]); return from(...a); };
    // Everything on its way arrives, on both sides, and Discord's side makes its one update.
    p.next = async (ms = 60) => { for (let i = 0; i < 3; i++) { p.tick(ms); await p.settle(); p.discord.fire(30); } };
    return { p, chat };
};
const add = (p, more) => { p.C.plugins.push({ name: "T", started: true, ...more }); return p.C.plugins.at(-1); };
const times = chat => chat.list.filter(r => r.message).map(r => r.message.timestamp ?? "-");

{   // ---- MessageLatency, ShowMeYourName: from the first look to a change ----
    const { p, chat } = await start({ plugins: ["messageLatency", "showMeYourName"] });
    check("Discord hasn't loaded a chat yet", [p.state("text.messageHeader"), p.state("text.authorName"), p.status("MessageLatency")], ["starting", "starting", { state: "yes", missing: [], without: ["image.inline"].filter(f => p.state(f) !== "starting"), started: true, notes: [] }]);
    const id = ms => String(BigInt(ms) << 22n);
    const late = message(id(9000), { nonce: id(4000) }), intime = message(id(9500), { nonce: id(9400), author: { ...late.author, id: "6", username: "bob", globalName: "Bob" } });
    chat.open(p, "1", [late, intime]);
    check("the first look doesn't wait: as Discord made it", times(chat), [TIME, TIME]);
    await p.next();
    check("ready", [p.state("text.messageHeader"), p.state("text.authorName")], ["yes", "yes"]);
    check("the delay in words, on the late one only", chat.row(late.id).timestamp, `${TIME}  ·  delay of 5 seconds`);
    check("not on the other", chat.row(intime.id).timestamp, TIME);
    check("also for VoiceOver", chat.row(late.id).timestampAccessibilityLabel, "Today, 1 o'clock, delay of 5 seconds");
    check("the name", [chat.row(late.id).username, chat.row(intime.id).username], ["Ann", "Bob"]);   // the same but for capitals
    const other = message(id(9600), { author: { ...late.author, id: "7", username: "cee99", globalName: "Cee" } });
    chat.set([late, intime, other]);
    await p.next();
    check("a new message: its own name, and nothing else is sent again", [chat.row(other.id).username, chat.sent.slice(2)], ["cee99 (Cee)", [[other.id], [other.id]]]);

    chat.set([intime, other]);
    check("a deleted one takes its text with it", times(chat), [TIME, TIME]);
    const edited = message(intime.id, { ...intime, content: "edited" });
    chat.set([edited, other]);
    await p.next();
    check("an edit keeps what is right", [chat.row(intime.id).content[0].content, chat.row(intime.id).timestamp, chat.row(other.id).username], ["edited", TIME, "cee99 (Cee)"]);
    chat.go([message("900", { author: intime.author })]);
    await p.next();
    check("another channel starts clean", [chat.list.length, times(chat)], [2, [TIME]]);
    p.setPlugin("ShowMeYourName", false);
    chat.go([late, other]);
    await p.next();
    check("switched off: Discord's name", chat.row(other.id).username, "Cee");
    p.setPlugin("ShowMeYourName", true);
    await p.next();
    check("and on again, for what is on screen", chat.row(other.id).username, "cee99 (Cee)");
    p.setPlugin("ShowMeYourName", false);
    await p.next();
    check("and off", [chat.row(other.id).username, chat.row(late.id).timestamp], ["Cee", `${TIME}  ·  delay of 5 seconds`]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- ReplyTimestamp: the name above a reply ----
    const { p, chat } = await start({ plugins: ["replyTimestamp"] });
    const at = (...d) => new Date(2026, 0, ...d), id = d => String(BigInt(d.getTime() - 1420070400000) << 22n);
    const { message: m } = await import("./phone_chat.mjs"), bob = { ...m("0").author, id: "6", username: "bob", globalName: "Bob" };
    const old = m(id(at(14, 18, 39)), { author: bob }), time = d => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const list = [m(id(at(14, 20, 0)), { answers: old }), m(id(at(15, 0, 5)), { answers: old }), m(id(at(18, 9, 0)), { answers: old }), m(id(at(30, 9, 0)), { answers: old }), m(id(at(31, 9, 0)), { gone: true })];
    chat.open(p, "1", list);
    await p.next();
    const names = list.map(x => chat.row(x.id).referencedMessage?.message?.username), t = time(at(14, 18, 39));
    check("the time, as it is seen from the reply", names, [`Bob [${t}]`, `Bob [Yesterday at ${t}]`, `Bob [Last Wednesday at ${t}]`, `Bob [${at(14).toLocaleDateString()}]`, undefined]);
    check("the rest of the line is Discord's, and so is a deleted one", [chat.row(list[0].id).referencedMessage.message.content, chat.row(list[4].id).referencedMessage], ["short", { state: 1, content: "deleted" }]);
    chat.set([...list]);
    check("the same questions aren't asked again", p.asks.filter(a => a[1] === "rows").length, 1);
    p.setPlugin("ReplyTimestamp", false);
    await p.next();
    check("switched off", chat.row(list[0].id).referencedMessage.message.username, "Bob");
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- PlatformIndicators and ShowHiddenThings: icons become words ----
    const { p, chat } = await start({ plugins: ["platformIndicators", "showHiddenThings"] });
    p.C.dispatchFlux?.("x");
    const { PresenceStore, GuildMemberStore } = p.shim("@webpack/common");
    let state = { 5: { mobile: "online" } }, until = "2999-01-01T00:00:00Z";
    PresenceStore.getState = () => ({ clientStatuses: state });
    PresenceStore.getClientStatus = id => state[id];
    GuildMemberStore.getMember = () => ({ communicationDisabledUntil: until });
    chat.open(p, "1", [message("10")]);
    await p.next();
    check("the labels of both", chat.row("10").timestamp, `${TIME}  ·  Mobile  ·  timed out`);
    state = { 5: { desktop: "idle", mobile: "online" } };
    globalThis.__native.requestRedraw();
    await p.next();
    check("on two devices", chat.row("10").timestamp, `${TIME}  ·  Desktop, Mobile  ·  timed out`);
    until = null; state = {};
    globalThis.__native.requestRedraw();
    await p.next();
    check("gone with what they were for", chat.row("10").timestamp, TIME);
}
{   // ---- a client that can draw icons elsewhere: a row still gets words ----
    const { p, chat } = await start({ system: others({ "text.memberRow": {}, "image.inline": {} }) });
    const h = p.C.h;
    add(p, { renderMessageDecoration: () => h("svg", { viewBox: "0 0 1 1", "aria-label": "late" }, h("path", { d: "M0 0" })) });
    ok("icons are on", globalThis.__native.iconMarker("a.svg", "", 0, 0, "") !== "");
    chat.open(p, "1", [message("10")]);
    await p.next();
    check("the label", chat.row("10").timestamp, `${TIME}  ·  late`);
}
{   // ---- nobody adds anything: rows are none of Cinder's business ----
    const { p, chat } = await start({ plugins: ["textReplace"] });
    let looks = 0;
    const watched = id => Object.defineProperty(message(id), "mentions", { get() { looks++; return []; } });
    const list = Array.from({ length: 50 }, (_, i) => watched(String(100 + i)));
    chat.open(p, "1", list);
    await p.next();
    looks = 0;
    p.asks.length = 0;
    for (let i = 0; i < 20; i++) { chat.set([...list, watched(String(500 + i))]); await p.next(); }
    check("not one question", p.asks.filter(a => a[0].startsWith("text.") || a[0] === "slot.message"), []);
    check("and no update of ours", chat.sent.length, 21);
    check("the messages aren't even looked at", looks, 0);
    add(p, { renderMessageDecoration: () => "new" });
    globalThis.__native.requestRedraw();
    await p.next();
    check("one that starts reaches what is on screen, in one update", [chat.row("100").timestamp, chat.sent.length], [`${TIME}  ·  new`, 22]);
}
{   // ---- a busy channel: many rows, few questions, few updates ----
    const { p, chat } = await start();
    let calls = 0, word = "a";
    add(p, { renderMessageDecoration: ({ message: m }) => { calls++; return m.author.id === "5" ? word : null; }, messageAuthorName: (m, name) => m.author.id === "6" ? `${name}!` : name });
    const who = i => ({ ...message("0").author, id: i % 2 ? "5" : "6" });
    let list = Array.from({ length: 80 }, (_, i) => message(String(1000 + i), { author: who(i) }));
    chat.open(p, "1", list);
    await p.next();
    check("80 rows: one question list each, one update for both", [p.asks.filter(a => a[1] === "rows").map(a => a[0]).sort(), chat.sent.length, chat.sent[1].length], [["text.authorName", "text.messageHeader"], 2, 80]);
    p.asks.length = calls = chat.sent.length = 0;
    for (let i = 0; i < 30; i++) { list = [...list.slice(1), message(String(2000 + i), { author: who(i) })]; chat.set(list); await p.next(); }
    check("30 new messages: 30 questions, not 2400", [calls, chat.sent.every(s => s.length === 1), chat.sent.length], [30, true, 60]);
    chat.sent.length = 0;
    word = "b";
    for (let i = 0; i < 50; i++) globalThis.__native.requestRedraw();
    await p.next();
    check("a change goes to the rows it is for, once", [chat.sent.length, chat.sent[0].length, chat.row("2029").timestamp], [1, 40, `${TIME}  ·  b`]);
    chat.sent.length = 0;
    globalThis.__native.requestRedraw();
    await p.next();
    check("nothing has changed: nothing is sent", chat.sent, []);
}
{   // ---- Discord holds back changes, and makes the rows again meanwhile ----
    const { p, chat } = await start();
    const t = add(p, { renderMessageDecoration: () => "one" });
    const list = [message("10"), message("11", { author: { ...message("0").author, id: "6" } })];
    chat.open(p, "1", list);
    chat.blocked = true;
    await p.next();
    check("not sent past it", chat.row("10").timestamp, TIME);
    chat.set([...list]);                       // the same messages: Discord sends nothing
    chat.release();
    check("still the old one", chat.row("10").timestamp, TIME);
    p.discord.fire(1000);
    check("then it is made up for", [chat.row("10").timestamp, chat.row("11").timestamp], [`${TIME}  ·  one`, `${TIME}  ·  one`]);
    t.renderMessageDecoration = () => "two";
    globalThis.__native.requestRedraw();
    p.tick(60); await p.settle();
    chat.set([...list]);                       // between the answer and our update
    p.discord.fire(30);
    check("a row made again in between isn't forgotten", chat.row("10").timestamp, `${TIME}  ·  two`);
    chat.close();
    t.renderMessageDecoration = () => "three";
    globalThis.__native.requestRedraw();
    await p.next();
    check("a closed chat gets nothing", chat.list, []);
    check("nothing failed", p.reports.filter(r => r !== "running"), []);
}
{   // ---- what isn't a message with a name, and what plugins get to see ----
    const { p, chat } = await start();
    let seen;
    add(p, { renderMessageDecoration: ({ message: m }) => { seen = m; return `${"x".repeat(100)}`; }, messageAuthorName: () => "" });
    chat.open(p, "1", [message("10", { type: 7, author: { id: "9", username: "new" } }), message("11", { embeds: [{ type: "rich", rawTitle: "t", contentScanVersion: 3 }], nonce: "123" }), message("12")]);
    await p.next();
    check("a line of Discord's stays, and so does a message without a name", [chat.row("10").timestamp, chat.row("12").timestamp], [TIME, undefined]);
    check("a long text is cut", chat.row("11").timestamp.length, TIME.length + 5 + 80);
    check("no answer: Discord's name", chat.row("11").username, "Ann");
    const [, , asked] = p.asks.find(a => a[1] === "rows"), sent = JSON.parse(asked)[0][0][1];
    const names = JSON.parse(readFileSync(new URL("../host/gateway.json", import.meta.url), "utf8"));
    check("only fields that gateway.json names", sent, makeFilter(names)("MESSAGE_CREATE", sent));
    ok("nothing of the account", !/not for plugins/.test(asked) && seen.author.username === "ann" && sent.nonce === "123", asked);
}
{   // ---- errors: the row is always Discord's own at least ----
    const { p, chat } = await start();
    add(p, { renderMessageDecoration() { throw Error("broken"); }, messageAuthorName() { throw Error("broken"); } });
    chat.open(p, "1", [message("10")]);
    await p.next();
    check("a plugin that breaks", [chat.row("10").timestamp, chat.row("10").username, chat.row("10").content[0].content], [TIME, "Ann", "hi"]);
    const strange = Object.defineProperty(message("11", { author: { ...message("0").author, id: "6" } }), "mentions", { get() { throw Error("odd"); } });
    chat.set([message("10"), strange]);
    await p.next();
    check("a message that can't be read", [chat.row("11").content[0].content, p.reports.includes("row")], ["hi", true]);
}
{   // ---- a Discord that is different ----
    for (const [what, options] of Object.entries({
        "no refresh": { without: [`${N}hooks/useRelativeTimestampUpdates.tsx`] },
        "no row data": { without: [`${R}MessageWithContent.tsx`], files: { [`${R}MessageWithContent.tsx`]: () => ({ generateRow() { }, generateMessageRowData: "no function" }) } },
    })) {
        const chat = makeChat(options);
        const p = await startPhone({ plugins: ["showMeYourName"], discord: chat.files });
        for (const path of [`${R}MessageWithContent.tsx`, `${N}hooks/useRelativeTimestampUpdates.tsx`, `${N}MessagesRenderer.tsx`]) try { p.discord.r(path); } catch { }
        p.discord.fire(60000);
        await p.settle();
        check(`${what}: it says so`, [p.state("text.messageHeader"), p.state("text.authorName"), p.status("ShowMeYourName").state], ["missing", "missing", "no"]);
    }
    // One that only looks like it: another path with the same function.
    const chat = makeChat({ files: { "modules/other/Rows.tsx": () => ({ generateMessageRowData: () => "other" }) } });
    const p = await startPhone({ plugins: ["showMeYourName"], discord: chat.files });
    check("a module of the same shape elsewhere is left alone", [p.discord.r("modules/other/Rows.tsx").generateMessageRowData(), p.state("text.authorName")], ["other", "starting"]);
    p.C.plugins.push({ name: "T", started: true, messageAuthorName: () => "new" });
    chat.open(p, "1", [message("10")]);
    for (let i = 0; i < 3; i++) { p.tick(60); await p.settle(); p.discord.fire(30); }
    check("and the real one is still found", chat.row("10").username, "new");
}
{   // ---- switched on while the chat is below another screen, where what is sent to it gets lost ----
    const { p, chat } = await start({ plugins: ["platformIndicators"] });
    p.setPlugin("PlatformIndicators", false);
    chat.open(p, "1", [message("10"), message("11", { author: { ...message("1").author, id: "6" } })]);
    await p.next();
    chat.covered = true;
    add(p, { renderMessageDecoration: () => "new" });
    globalThis.__native.decorationsChanged();
    await p.next();
    check("lost", times(chat), [TIME, TIME]);
    // From one page of the settings to another, and back to the chat.
    chat.route = "settings-2";
    chat.moved();
    for (let i = 0; i < 2; i++) { p.discord.fire(500); await p.settle(); }
    chat.covered = false;
    chat.route = "channel-1";
    chat.moved();
    for (let i = 0; i < 2; i++) { p.discord.fire(500); await p.settle(); }
    check("there when the user is back", times(chat), [`${TIME}  ·  new`, `${TIME}  ·  new`]);
    const sent = chat.sent.length;
    chat.moved();
    for (let i = 0; i < 2; i++) { p.discord.fire(500); await p.settle(); }
    check("and not again and again", chat.sent.length, sent);
}
done();
