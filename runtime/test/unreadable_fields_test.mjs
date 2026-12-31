// Node test: a plugin's fields are its own code, and reading one can throw. A plugin like that doesn't
// start, stands in nobody's way while it is off, and what a protecting one checks is held back
// while it is on, with a note that names it.
// Run: node runtime/test/unreadable_fields_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages", SLOT = "req:POST /channels/:id/attachments", TYPING = "block:POST /channels/:id/typing";
const toasts = [], logs = [], on = new Set(), notices = new Map();
let guarded = {};
const C = bootCinder({
    now: () => 1000, pluginEnabled: n => on.has(n), log: (level, t) => logs.push(String(t)),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    toast: m => { toasts.push(String(m)); return true; }, httpFallback: () => { }, httpGuarded: t => { guarded = JSON.parse(t); },
    noticeShow: (id, t) => { notices.set(id, t); return true; }, noticeClear: id => notices.delete(id),
}, { allowErrors: /can't be read|can't be described|: Error/ });
await bundle([{ ts: `
    import definePlugin from "@utils/types";
    globalThis.bad = false;
    const no = v => { if (globalThis.bad) throw new Error("no"); return v; };
    // its options can't be read, its handlers can
    definePlugin({ name: "Known", description: "d", authors: [], protects: "message text", get settings() { return no(undefined); },
        httpRequest: { "POST /channels/:id/messages"(b) { b.content = "checked"; return b; } }, httpBlock: { "POST /channels/:id/typing"() { return true; } },
        gatewaySend: { IDENTIFY() { }, PRESENCE_UPDATE() { } }, gateway: { TYPING_START() { } } });
    // its handlers can't
    definePlugin({ name: "Closed", description: "d", authors: [], protects: ["file names"],
        get httpRequest() { return no({}); }, get httpBlock() { return no({}); }, get gatewaySend() { return no({}); } });
    // not a protecting one
    definePlugin({ name: "Plain", description: "d", authors: [], get httpRequest() { return no({ "POST /channels/:id/messages"() { } }); }, get gatewaySend() { return no({}); } });
    // the names' colours
    definePlugin({ name: "Colours", description: "d", authors: [], get userColor() { throw new Error("no"); } });
    // fields that every plugin is asked for: one that can't be read is no reason to skip the others
    globalThis.broken = new Set(); globalThis.seen = [];
    const FIELDS = ["flux", "gateway", "contextMenus", "keybindsNeedMessageClicks", "onOpenLink", "onChannelClick", "onMessageClick", "stickerToDraft", "messageAuthorName",
        "messageReplyName", "typingSeveralText", "typingSeveralNames", "typingDecorate", "channelListName", "listUserName", "renderMessageDecoration", "renderMemberListDecorator", "refuseSend"];
    const breaking = p => { for (const f of FIELDS) { const v = p[f]; Object.defineProperty(p, f, { enumerable: true, get() { if (globalThis.broken.has(p.name)) throw new Error("no"); return v; } }); } return p; };
    definePlugin(breaking({ name: "Breaks", description: "d", authors: [] }));
    definePlugin(breaking({ name: "Guards", description: "d", authors: [], protects: "message text", flux: { MESSAGE_CREATE() { } }, gateway: { MESSAGE_CREATE() { } },
        refuseSend() { return false; }, httpRequest: { "POST /channels/:id/messages"() { } }, stop() { globalThis.seen.push("stop"); } }));
    definePlugin({ name: "Works", description: "d", authors: [], flux: { MESSAGE_CREATE() { globalThis.seen.push("flux"); }, INITIAL_GUILD() { } }, gateway: { MESSAGE_CREATE(d) { d.content = "changed"; return d; } },
        contextMenus: { "user-context"(children) { children.push({ $$typeof: Symbol.for("x") }); globalThis.seen.push("menu"); } },
        onOpenLink: () => "https://example.org/", onChannelClick(_, e) { e.preventDefault(); }, onMessageClick(m, c, e) { e.preventDefault(); }, stickerToDraft: () => true, messageAuthorName: () => "name",
        messageReplyName: () => "name", typingSeveralText: () => "typing", typingDecorate: () => "typing", channelListName: () => "name", listUserName: () => "name", renderMessageDecoration: () => "deco", renderMemberListDecorator: () => "list",
        typingSeveralNames: () => [{ name: "a" }, { name: "b" }] });
    export default definePlugin({ name: "After", description: "d", authors: [], userColor: () => "#010203", start() { globalThis.after = true; } });
` }], { imports: BOOT_IMPORTS });

on.add("After"); C.syncOne("After");
check("a plugin after one whose userColor can't be read starts, and colours", [globalThis.after, C.userColor("member", "1", "2", "a")], [true, "66051"]);

globalThis.bad = true;
const list = JSON.parse(C.describe()), of = n => list.find(p => p.name === n);
check("the keys that can be read are in the list, though the rest can't be described", [of("Known").protects, of("Known").gateway.sort()],
    [true, ["TYPING_START", TYPING, SEND, "send:2", "send:3"].sort()]);
const held = ["send:2", "send:3", SEND, "req:PATCH /channels/:id/messages/:id", "req:POST /channels/:id/threads", "req:POST /interactions", SLOT, TYPING, "block:POST /science"];
check("those that can't be read: what a user writes, their files' names, what others see", of("Closed").gateway.sort(), held.sort());
check("one that protects nothing: none", [of("Plain").protects, of("Plain").gateway], [false, []]);

const message = () => C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "hi" }));
const presence = JSON.stringify({ op: 3, d: { status: "online", since: 0, activities: [], afk: false } });
const all = () => { toasts.length = 0; return [message(), C.http(TYPING, "/channels/1/typing", 0, ""), C.intercept("send:3", presence), toasts.length]; };
for (const p of list) C.syncOne(p.name);
check("all of them off: nothing is held back, no note", [all(), notices.size, guarded], [["", "", "", 0], 0, {}]);

on.add("Plain"); C.syncOne("Plain");
check("one that protects nothing is on: nothing is held back", [all(), notices.size], [["", "", "", 0], 0]);

for (const [name, what] of [["Known", "message text"], ["Closed", "file names"]]) {
    on.add(name); C.syncOne(name);
    check(`${name} is on: held back, and named`, all(), ["{}", "BLOCK", "HOLD", 1]);
    check("... in the note", toasts[0], `Not sent: ${name} (protects ${what}) can't be read. Switch it off to send this.`);
    check("... and in a notice", [...notices.values()], [`${name} can't be read, so Cinder holds back what it would check (${what}). It needs an update. Switch it off to go on without it.`]);
    check("... the core's own default too", [guarded[SEND], guarded[TYPING]], ["refuse", "block"]);
    on.delete(name); C.syncOne(name);
    check("off again: nothing is", [all(), notices.size, guarded], [["", "", "", 0], 0, {}]);
}

// one that runs already when its fields can't be read any more
globalThis.bad = false;
C.describe(); on.add("Closed"); C.syncOne("Closed");
check("it runs: nothing is held back", all(), ["", "", "", 0]);
globalThis.bad = true;
check("then its handlers can't be read: as when one fails", [all(), toasts[0]],
    [["{}", "BLOCK", "HOLD", 1], "Not sent: Closed (protects file names) can't be read. Switch it off to send this."]);
check("said once in the log per field", logs.filter(l => l.startsWith("Closed: its httpRequest can't be read")).length, 1);
on.delete("Closed"); C.syncOne("Closed"); globalThis.bad = false;

// A plugin that runs and one of whose fields can't be read any more: the plugins after it get everything.
for (const n of ["Breaks", "Works"]) { on.add(n); C.syncOne(n); }
globalThis.broken.add("Breaks");
const raw = JSON.stringify({ id: "5", channel_id: "7", guild_id: "8", content: "", author: { id: "9", username: "u" } });
C.channelById = id => ({ id, guild_id: "8", name: "c", type: 0 });
const event = JSON.stringify({ op: 0, t: "MESSAGE_CREATE", s: 1, d: JSON.parse(raw) });
const works = {
    "an event": () => { globalThis.seen.length = 0; C.flux("MESSAGE_CREATE", event); return globalThis.seen.includes("flux"); },
    "a frame before Discord has it": () => JSON.parse(C.intercept("MESSAGE_CREATE", event)).d.content === "changed",
    "a menu": () => { globalThis.seen.length = 0; C.navMenu("user-context", "9", "8"); return globalThis.seen.includes("menu"); },
    "a link": () => C.openLink("https://example.com/") === "https://example.org/",
    "a click on a channel": () => C.channelClick("7", 1),
    "a click on a message": () => JSON.parse(C.messageClick(raw, 1, "{}")).prevented,
    "a sticker": () => C.stickerToDraft("7"),
    "the name above a message": () => C.messageAuthorName(raw, "u") === "name",
    "the name above a reply": () => C.messageReplyName(raw, "u", raw) === "name",
    "who types": () => C.typingSeveral() === "typing" && C.typingDecorate("x") === "typing" && C.typingSeveralNames("a and b") === "1,-1,1,-1",
    "a channel's name": () => C.channelListName("7", "c") === "name",
    "a message's time": () => C.messageDecoration(raw) === "deco",
    "a user's name in a list": () => C.rowName("8", "", "9", "u") === "name",
    "a member's name": () => C.memberDecoration("8", "9", "0") === "list",
    "the box": () => C.refuseSend("hi", "7") === false,
};
for (const [what, f] of Object.entries(works)) {
    let got;
    try { got = f(); } catch (e) { got = `threw: ${e.message}`; }
    check(`${what}: a plugin that can't be read doesn't stop the next one`, got, true);
}
check("what it can't read is said once per field", ["flux", "gateway", "onOpenLink"].map(f => logs.filter(l => l.startsWith(`Breaks: its ${f} can't be read`)).length), [1, 1, 1]);
check("one that protects nothing goes on", C.plugins.find(p => p.name === "Breaks").started, true);

// A protecting one that gets no events any more: what it checks is held back, and it says so.
on.add("Guards"); C.syncOne("Guards");
check("it runs: a message goes out", [message(), C.refuseSend("hi", "7")], ["", false]);
globalThis.broken.add("Guards"); toasts.length = 0;
check("its refuseSend can't be read: the text stays in the box, with a note", [C.refuseSend("hi", "7"), toasts],
    [true, ["Not sent: Guards (protects message text) can't be read. Switch it off to send this."]]);
globalThis.seen.length = 0;
C.flux("MESSAGE_CREATE", event);
check("the event still comes to the others", globalThis.seen, ["flux"]);
C.tick();
check("then it is stopped, and its messages are held back", [globalThis.seen, message(), C.plugins.find(p => p.name === "Guards").started], [["flux", "stop"], "{}", false]);
check("and named", [...notices.values()], ["Guards can't be read, so Cinder holds back what it would check (message text). It needs an update. Switch it off to go on without it."]);
on.delete("Guards"); C.syncOne("Guards");
check("switched off: nothing is", [message(), C.refuseSend("hi", "7"), notices.size], ["", false, 0]);

// The same when it was described again before the event came, as when another user plugin is loaded.
globalThis.broken.delete("Guards"); C.describe(); on.add("Guards"); C.syncOne("Guards");
const running = () => C.plugins.find(p => p.name === "Guards").started;
check("described again and switched on: it runs", [running(), message()], [true, ""]);
globalThis.broken.add("Guards");
C.beginUser(); C.endUser();
C.flux("MESSAGE_CREATE", event); C.tick();
check("described while it can't be read, then an event: stopped, held back and named", [running(), message(), [...notices.values()].map(n => n.split(",")[0])], [false, "{}", ["Guards can't be read"]]);
on.delete("Guards"); C.syncOne("Guards");
// Switched off and on before its turn to be stopped came: that turn is over.
globalThis.broken.delete("Guards"); C.describe(); on.add("Guards"); C.syncOne("Guards");
globalThis.broken.add("Guards"); C.flux("MESSAGE_CREATE", event); globalThis.broken.delete("Guards");
on.delete("Guards"); C.syncOne("Guards"); C.describe(); on.add("Guards"); C.syncOne("Guards");
C.tick();
check("switched off and on again meanwhile: it runs", [running(), message(), notices.size], [true, "", 0]);
globalThis.broken.add("Guards"); C.flux("MESSAGE_CREATE", event); C.tick();
check("and is stopped the next time too", [running(), message()], [false, "{}"]);
on.delete("Guards"); C.syncOne("Guards");

// The check of a message, given as a field, can't be read when the plugin starts.
C.beginUser();
await bundle([{ ts: `
    import definePlugin from "@utils/types";
    import "@api/MessageEvents";
    const late = name => ({ name, description: "d", authors: [], get onBeforeMessageSend() { if (globalThis.late) throw new Error("no"); return () => { }; } });
    definePlugin(late("LatePlain"));
    export default definePlugin(Object.defineProperty(late("LateGuard"), "protects", { value: "message text" }));
` }], { imports: BOOT_IMPORTS });
check("both late fixtures were loaded", JSON.parse(C.endUser()).map(p => p.name), ["LatePlain", "LateGuard"]);
globalThis.late = false; C.describe(); globalThis.late = true;
on.add("LatePlain"); C.syncOne("LatePlain");
check("of one that protects nothing: messages go out", message(), "");
on.add("LateGuard"); C.syncOne("LateGuard");
toasts.length = 0;
check("of a protecting one: they don't", [message(), toasts], ["{}", ["Not sent: LateGuard (protects message text) can't be read. Switch it off to send this."]]);
on.delete("LateGuard"); C.syncOne("LateGuard");
check("switched off: they do again", message(), "");
done();
