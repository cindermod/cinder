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
    check("... in the note", toasts[0].startsWith(`Not sent: ${name} (protects ${what}) isn't running`), true);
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
check("then its handlers can't be read: as when one fails", all(), ["{}", "BLOCK", "HOLD", 1]);
check("said once in the log per field", logs.filter(l => l.startsWith("Closed: its httpRequest can't be read")).length, 1);
done();
