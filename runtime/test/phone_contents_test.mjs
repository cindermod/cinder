// What is in messages reaches Cinder on a phone only while a plugin that is on reads messages (docs/host-contract.md,
// "Message contents"). Everything a message can go through is used here, with the plugins' normal files: the gateway,
// the chat, a long press, a double tap, sending, editing, the draft, the history and a plugin's own request.
import fs from "node:fs";
import path from "node:path";
import { R, check, done, ok } from "./harness.mjs";
import { PATH, http } from "./phone_http.mjs";
import { CHANNEL, GUILD, ME, everything, people, raw, ready, record, reseed } from "./phone_everything.mjs";
import { folders, runtime } from "../host/build.mjs";

const { info } = await runtime(folders);
const about = name => info.plugins.find(p => p.name === name || p.folder === name);
const DEFAULT = info.plugins.filter(p => (p.enabledByDefault || p.required) && !p.leftOut).map(p => p.folder);
const SHEET = "modules/messages/native/long_press/LongPressMessageActionSheet.tsx";
// In every field that holds something of what somebody wrote, sent or attached.
const PRIVATE = /PRIVATE/;
const letter = (more = {}) => raw({
    content: "PRIVATE text", type: 0, nonce: null, mentions: [{ ...people[8], username: "PRIVATE_mention" }], mention_roles: ["777PRIVATE"], components: [{ type: 1, components: [{ type: 2, label: "PRIVATE button", custom_id: "PRIVATE" }] }],
    attachments: [{ id: "1", filename: "PRIVATE.png", description: "PRIVATE alt", url: "https://cdn.discordapp.com/PRIVATE.png", proxy_url: "https://media.discordapp.net/PRIVATE.png", content_type: "image/png", size: 1, width: 1, height: 1 }],
    embeds: [{ type: "rich", title: "PRIVATE title", description: "PRIVATE description", url: "https://example.com/PRIVATE" }], sticker_items: [{ id: "2", name: "PRIVATE sticker", format_type: 1 }],
    poll: { question: { text: "PRIVATE question" }, answers: [] }, referenced_message: { id: "3", content: "PRIVATE answer", author: people[2], channel_id: CHANNEL },
    message_snapshots: [{ message: { content: "PRIVATE forward", embeds: [], attachments: [] } }], reactions: [{ emoji: { id: null, name: "PRIVATE" }, count: 1, me: false }], ...more,
});
const client = m => Object.assign(record(m), { mentions: m.mentions.map(u => u.id), stickerItems: m.sticker_items, reactions: m.reactions, messageSnapshots: m.message_snapshots, components: m.components });

async function phone(plugins, options = {}) {
    reseed();
    const it = await everything({ plugins, standIns: false, answer: ({ url }) => /messages/.test(url) ? { status: 200, body: [letter({ id: "1500000000000000000" })] } : { status: 200, body: {} }, ...options });
    const { p, d } = it;
    it.crossed = new Set();
    const see = (id, name, text) => { if (PRIVATE.test(text ?? "")) it.crossed.add(`${id} ${name}`); };
    p.host.from = (from => (s, id, name, args) => { see(id, name === ":ask" ? JSON.parse(args)[1] : name, args); return from(s, id, name, args); })(p.host.from);
    it.receive("READY", ready({ guilds: 2 }));
    p.C.setSelected(CHANNEL); d.selected = CHANNEL;
    for (let i = 0; i < 3; i++) await it.round(400);
    while (d.sheets.length) d.sheets.pop().root.unmount();
    return it;
}
// Uses everything once. Returns where something private went to the runtime.
async function use(it) {
    const { p, chat, d, box } = it, m = letter(), mine = letter({ author: people[0] });
    it.crossed.clear();
    it.last = m;
    it.receive("MESSAGE_CREATE", m); it.receive("MESSAGE_CREATE", mine);
    it.receive("MESSAGE_UPDATE", { ...m, content: "PRIVATE edited", edited_timestamp: "2026-01-02T00:00:00Z" });
    if (it.open) chat.go([client(m), client(mine)]); else { chat.open(p, CHANNEL, [client(m), client(mine)]); it.open = true; it.input = box.open(p, CHANNEL); }
    for (let i = 0; i < 4; i++) await it.round(300);
    it.sheet = d.labels(await d.show(p, SHEET, { message: client(m), channel: { id: CHANNEL, guild_id: GUILD } })).flat();
    while (d.sheets.length) d.sheets.pop().root.unmount();
    chat.tap("handleDoubleTapMessage", { messageId: m.id });
    it.input.type("PRIVATE draft"); await it.round(50);
    it.input.send(); for (let i = 0; i < 4; i++) await it.round(50);
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage(CHANNEL, { content: "PRIVATE file", tts: false }, undefined, { attachmentsToUpload: [{ filename: "PRIVATE.pdf" }] });
    p.discord.r("actions/MessageActionCreators.tsx").default.editMessage(CHANNEL, mine.id, { content: "PRIVATE edit" });
    await http(p).get({ url: `/channels/${CHANNEL}/messages`, query: { limit: 50 } });
    await http(p).get({ url: `/channels/${CHANNEL}/messages/search`, query: { content: "PRIVATE" } }).catch(() => { });
    it.receive("MESSAGE_DELETE", { id: m.id, channel_id: CHANNEL, guild_id: GUILD });
    for (let i = 0; i < 4; i++) await it.round(300);
    it.sent = box.sent.splice(0).map(([, x]) => x.content);
    return [...it.crossed].sort();
}
const clean = it => [it.p.failed, it.p.log.filter(l => /^(error|warn)/.test(l) && !/webpack|SpeechSynth/.test(l))];

{   // ---- fresh install, default plugins: no contents ----
    const it = await phone(DEFAULT), { p } = it;
    const crossed = await use(it), on = p.C.plugins.filter(x => x.started).map(x => x.name).sort();
    ok("the default plugins run", ["NoTrack", "Settings"].every(n => on.includes(n)), on.join());
    if (about("messageLogger").needs.flat().every(n => n !== "cpp")) ok("MessageLogger too", on.includes("MessageLogger"), JSON.stringify(p.status("MessageLogger")));
    check("none of them reads messages", on.filter(n => p.C.readsMessages(n)), []);
    check("nothing of what is in messages reaches Cinder", crossed, []);
    check("messages go out as they were typed", it.sent, ["PRIVATE draft", "PRIVATE file"]);
    const { MessageStore, ReadStateStore } = p.shim("@webpack/common"), kept = MessageStore.getMessage(CHANNEL, it.last.id);
    check("what the stores know: which message, when, from whom", [kept.id, kept.author.id, kept.timestamp, kept.content, kept.attachments, kept.embeds], [it.last.id, it.last.author.id, it.last.timestamp, "", [], []]);
    check("unread channels still work", ReadStateStore.lastMessageId(CHANNEL) >= it.last.id, true);
    check("nothing failed", clean(it), [[], []]);
}
{   // ---- a plugin that reads messages goes on, and off again ----
    const it = await phone([...DEFAULT, "viewRaw"], {}), { p } = it;
    const { MessageStore } = p.shim("@webpack/common");
    const all = await use(it);
    ok("on: the gateway and the menu have what it needs", ["gateway.events event", "menu.message entries"].every(x => all.includes(x)), all.join());
    ok("sending still tells nobody: it doesn't listen to that", !all.some(x => x.startsWith("message.send")), all.join());
    check("the store has the text", MessageStore.getMessage(CHANNEL, it.last.id).content, "PRIVATE edited");
    p.setPlugin("ViewRaw", false); await it.round(100);
    check("off: what was kept is gone", MessageStore.getMessage(CHANNEL, it.last.id), undefined);
    check("and nothing more comes", await use(it), []);
    it.server.sent.length = 0;
    p.setPlugin("ViewRaw", true); for (let i = 0; i < 4; i++) await it.round(100);
    check("on again, with a chat open: its messages are loaded once", [it.server.sent.filter(s => s.method === "GET" && s.url === `/channels/${CHANNEL}/messages`).length, MessageStore.getMessage(CHANNEL, "1500000000000000000")?.content], [1, "PRIVATE text"]);
    check("nothing failed", clean(it), [[], []]);
}
{   // ---- each plugin alone: contents only for those that say so ----
    const wrong = [], silent = [];
    for (const p of info.plugins.filter(p => !p.leftOut && !p.reads)) {
        const it = await phone([p.folder]);
        const where = await use(it);
        if (where.length) wrong.push(`${p.name}: ${where}`);
        const told = it.p.log.filter(l => l.includes("reads message contents"));
        if (told.length) silent.push(told[0].slice(0, 160));
    }
    check("no plugin that doesn't say so gets any", wrong, []);
    check("and none reads them all the same", silent, []);
}
{   // ---- a plugin that wants to see what is sent, but doesn't read it ----
    const it = await phone(["silentMessageToggle"]), { p } = it;
    const { default: Toggle } = p.shim("plugin:silentMessageToggle");
    void Toggle;
    const send = async (content, options) => { p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage(CHANNEL, { content, tts: false }, undefined, options); await it.round(50); return it.box.sent.splice(0)[0]; };
    p.C.definePlugin({ name: "Flags", description: "", authors: [], required: true, onBeforeMessageSend(_, m, o) { o.flags = 4096; m.content = "NOT THIS"; m.content += "x"; } });
    p.C.syncOne("Flags");
    await p.settle();
    const [, message, options] = await send("PRIVATE silent", { attachmentsToUpload: [{ filename: "PRIVATE.txt" }] });
    check("it can change the rest; the text and the files stay as they were", [message.content, options.flags, options.attachmentsToUpload], ["PRIVATE silent", 4096, [{ filename: "PRIVATE.txt" }]]);
    check("and saw nothing of them", [...it.crossed], []);
    p.C.plugins.find(x => x.name === "Flags").required = false; p.C.syncOne("Flags");
    p.C.definePlugin({ name: "Curious", description: "", authors: [], required: true, onBeforeMessageSend(_, m) { if (m.content.includes("x")) m.content = "y"; } });
    p.C.syncOne("Curious"); await p.settle();
    await send("PRIVATE again"); await send("PRIVATE again");
    check("one that reads it anyway is told once, by name, and what to add", p.log.filter(l => l.includes("[Curious]")), ["error [Curious] reads message contents (content) without saying so, and gets nothing on a phone. Add readsMessages: true to its definePlugin({ ... })."]);
}
{   // ---- what a plugin asks Discord for itself ----
    const it = await phone(["noTrack"]), { p } = it, { RestAPI } = p.shim("@webpack/common");
    const get = async url => { let r; RestAPI.get({ url }).then(x => { r = x; }, x => { r = x; }); for (let i = 0; i < 4; i++) await it.round(50); return r.body; };
    const list = await get(`/channels/${CHANNEL}/messages?limit=1`);
    check("messages come without their contents", [list.map(m => m.id), PRIVATE.test(JSON.stringify(list)), [...it.crossed]], [["1500000000000000000"], false, []]);
    const { strip } = await import("../host/message.mjs"), one = { id: "1", author: { id: "5" }, content: "PRIVATE", embeds: [], timestamp: "t" };
    const threads = { threads: [{ id: "9", name: "a thread" }], first_messages: [one, { ...one, referenced_message: one }], more: { deep: { message: one } } }, bare = strip(threads);
    check("nor from any other address: a message is known by its shape", [PRIVATE.test(JSON.stringify(bare)), bare.first_messages.map(m => [m.id, m.timestamp]), bare.threads === threads.threads], [false, [["1", "t"], ["1", "t"]], true]);
    const user = { id: "5", username: "a", content: "x", list: [{ id: "1", author: "a name", content: "x" }] };
    ok("what is no message stays the very same", strip(user) === user);
    p.C.definePlugin({ name: "Reader", description: "", authors: [], required: true, readsMessages: true }); p.C.syncOne("Reader"); await p.settle();
    check("with them, once one that is on reads messages", (await get(`/channels/${CHANNEL}/messages?limit=1`))[0].content, "PRIVATE text");
}
{   // ---- the settings ----
    const it = await phone(["settings", "viewRaw", "translate"]), { p } = it;
    p.setPlugin("Translate", false);
    check("a plugin's page", ["ViewRaw", "NoTrack", "MessageLogger", "ReviewDB", "AnonymiseFileNames"].map(n => !!about(n).reads), [true, false, false, false, true]);
    check("who reads now, and who would", p.C.readers().filter(x => ["ViewRaw", "Translate"].includes(x.name)), [{ name: "Translate", on: false }, { name: "ViewRaw", on: true }], v => JSON.stringify([...v].sort((a, b) => a.name < b.name ? -1 : 1)));
}
{   // ---- on, but it can't start ----
    const it = await phone(["viewRaw"]), { p } = it;
    p.C.definePlugin({ name: "Later", description: "", authors: [], required: true, readsMessages: true, start() { throw Error("not today"); } });
    p.C.syncOne("Later");
    check("the settings count it all the same", [p.C.plugins.find(x => x.name === "Later").started, p.C.readers().find(x => x.name === "Later")], [false, { name: "Later", on: true }]);
}
{   // ---- a plugin that protects something in messages counts ----
    const it = await phone(["anonymiseFileNames", "noTrack"], { settings: { AnonymiseFileNames: { anonymiseByDefault: true, method: 1, consistent: "photo" } } }), { p } = it;
    check("AnonymiseFileNames reads messages, NoTrack doesn't", ["AnonymiseFileNames", "NoTrack"].map(n => p.C.readsMessages(n)), [true, false]);
    const file = { filename: "PRIVATE.png" };
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage(CHANNEL, { content: "x", tts: false }, undefined, { attachmentsToUpload: [file] });
    await it.round(50);
    check("so it gets the name, and changes it", file.filename, "photo.png");
}
{   // ---- the runtime starts later, or not at all ----
    const calls = [];
    const it = await phone(["viewRaw"], { bridge: { receive() { }, from(...a) { calls.push(`${a.slice(1, 3).join(" ")}${PRIVATE.test(a[3]) ? " PRIVATE" : ""}`); return undefined; }, post: (s, id, name, args) => { if (PRIVATE.test(args)) calls.push(`${id} ${name} PRIVATE`); } } });
    await use(it);
    check("until it says that somebody reads messages, nothing of them leaves Discord", calls.filter(c => c.endsWith("PRIVATE")), []);
    check("it is asked at the start", calls[0], ":host contents");
    // Not even while a plugin that isn't about messages has it asked: what is typed goes out as it is.
    check("a message that is sent is among them, and goes out", [calls.includes("message.send message"), it.sent.slice(0, 2)], [true, ["PRIVATE draft", "PRIVATE file"]]);
}
{   // ---- the build: whoever reads them has to say so ----
    const tmp = fs.mkdtempSync(path.join(R, "out-contents-"));
    process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
    let n = 0;
    const build = async fields => {
        const dir = path.join(tmp, `p${++n}`); fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, "index.ts"), `import definePlugin from "@utils/types"; import { DraftStore } from "@webpack/common"; export default definePlugin({ name: "P${n}", description: "x", authors: [{ name: "x" }], ${fields} });`);
        try { return (await runtime([path.relative(path.join(R, "plugins"), dir).replaceAll("\\", "/")])).info.plugins[0].reads ?? false; } catch (e) { return e.message.replace(/^.*?p\d+: /, ""); }
    };
    const menu = 'contextMenus: { message(c, { message }) { console.log(message.content); } }';
    check("no word about it", await build(menu), "it reads message contents (.content): add readsMessages: true to its definePlugin({ ... }), or readsMessages: false if that is something else");
    check("yes, no", [await build(`readsMessages: true, ${menu}`), await build(`readsMessages: false, ${menu}`)], [true, false]);
    check("nonsense", await build(`readsMessages: "yes", ${menu}`), "readsMessages is true or false");
    check("the draft counts too", (await build('start() { console.log(DraftStore.getDraft("1", 0)); }')).startsWith("it reads message contents (.getDraft)"), true);
    check("changing whole messages without them can't work, also after a no", [await build('readsMessages: false, httpResponse: { "GET /channels/:id/messages"(b) { return b; } }'), await build('gateway: { MESSAGE_CREATE(d) { return d; } }')],
        ["GET /channels/:id/messages", "MESSAGE_CREATE"].map(x => `it changes whole messages (${x}): add readsMessages: true to its definePlugin({ ... })`));
    check("deleting one isn't reading it", await build('httpRequest: { "DELETE /channels/:id/messages/:id"() { } }'), false);
    check("protecting something in messages says it already", await build('protects: ["message text"], onBeforeMessageEdit() { }, httpRequest: { "POST /channels/:id/messages"(b) { b.attachments; } }'), true);
    check("protecting something else doesn't", await build('protects: ["typing"], httpBlock: { "POST /channels/:id/typing"() { return true; } }'), false);
}
done();
