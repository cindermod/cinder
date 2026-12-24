// Node test: protecting plugins check forum posts and slash commands too (@api/MessageEvents
// "forum posts and slash commands", #408), on the desktop core (it waits inside a request and
// refuses what must not go: js/cinder.js refusable).
// A forum post (POST /channels/:id/threads with body.message) goes through the protecting send
// listeners as a message does; their changes count. A slash command's text options (POST
// /interactions, type 2) are checked, never changed: a listener that changes one stops the command.
// Ordinary listeners are asked for neither. AnonymiseFileNames names a post's and a command's files
// as it names a message's.
// Run: node runtime/test/protectthreads_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const THREAD = "req:POST /channels/:id/threads", COMMAND = "req:POST /interactions", SEND = "req:POST /channels/:id/messages";
const SLOT = "req:POST /channels/:id/attachments", EDIT = "req:PATCH /channels/:id/messages/:id";
const logs = [], toasts = [];
let now = 1000;
const off = new Set(["AnonymiseFileNames", "Broken"]);   // plugins switched off
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const waitIO = ms => { const t = Date.now(); Atomics.wait(sleeper, 0, 0, ms); now += Date.now() - t; return false; };
const stored = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), log: (l, t) => logs.push([l, String(t)]),
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, runJobs: () => { }, waitIO, toast: m => { toasts.push(String(m)); return true; },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /Listener encountered|listener failed|boom|: Error\b/ });
check("windows core: waits inside a request, can't stop one", [C.host.has("wait"), C.host.full()], [true, false]);

globalThis.pt = { seen: [], ordinary: 0 };
const [, { default: Anon }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    const P = globalThis.pt;
    export const Guard = definePlugin({ name: "Guard", description: "d", authors: [], protects: "secrets",
        onBeforeMessageEdit(channelId, messageId, m) { if (m.content.includes("veto")) return { cancel: true }; },
        onBeforeMessageSend(channelId, m, o, p) {
            P.seen.push({ channelId, content: m.content, command: o.command ?? null, files: p.hasAttachments });
            if (m.content.includes("break")) throw new Error("boom");
            if (m.content.includes("veto")) return { cancel: true };
            if (m.content.includes("hang")) return new Promise(() => { });
            if (m.content.includes("hush")) m.content = "@silent " + m.content;
            m.content = m.content.replace("secret", "*****");
        } });
    // (protecting, its start fails: on but not running)
    export const Broken = definePlugin({ name: "Broken", description: "d", authors: [], protects: "posts",
        start() { throw new Error("boom: start"); }, onBeforeMessageSend() { }, onBeforeMessageEdit() { } });
    export const Replace = definePlugin({ name: "Replace", description: "d", authors: [],
        onBeforeMessageSend(_, m) { P.ordinary++; m.content = m.content.replace("teh", "the"); } });
` }, "plugins/anonymiseFileNames/index.ts"], { imports: BOOT_IMPORTS });
C.sync();
const reset = () => { pt.seen.length = 0; pt.ordinary = 0; logs.length = 0; toasts.length = 0; };
const out = a => a === "" ? "(as it was)" : JSON.parse(a);
const post = (content, extra = {}, ch = "5") => C.http(THREAD, `/channels/${ch}/threads`, 0,
    JSON.stringify({ name: "title secret", auto_archive_duration: 4320, applied_tags: ["1"], message: { content, ...extra } }));
const command = (options, extra = {}) => C.http(COMMAND, "/interactions", 0,
    JSON.stringify({ type: 2, application_id: "9", channel_id: "7", guild_id: "8", session_id: "s", nonce: "77", data: { version: "1", id: "3", name: "tag", type: 1, options }, ...extra }));
const text = (name, value) => ({ type: 3, name, value });
const warned = re => logs.some(([l, t]) => l === "warn" && re.test(t));

// ---- forum posts ------------------------------------------------------------------------------------
reset();
check("a forum post: the protecting listener's change counts, in the post's message",
    out(post("my secret teh")), { name: "title secret", auto_archive_duration: 4320, applied_tags: ["1"], message: { content: "my ***** teh", tts: false } });
check("... it got the message as a message is given (the forum's channel), the title not at all",
    pt.seen, [{ channelId: "5", content: "my secret teh", command: null, files: false }]);
check("... ordinary listeners aren't asked there (as in Vencord)", pt.ordinary, 0);

reset();
check("a forum post whose protecting listener fails: refused", post("break it"), "{}");
check("... with a note that names it", toasts, ["Post not made: Guard (protects secrets) failed. Try again."]);
reset();
check("a forum post the protecting listener cancels: refused", post("veto"), "{}");
check("... with a note that names it", toasts, ["Post not made: Guard cancelled it. Try again."]);
reset();
check("a forum post with files: the listener knows", [out(post("pic", { attachments: [{ id: "0", filename: "a.png", uploaded_filename: "u/a.png" }] })).message.content, pt.seen[0].files], ["pic", true]);
reset();
check("a listener that puts \"@silent \" in front makes the post's message silent",
    out(post("hush now")).message, { content: "hush now", tts: false, flags: 4096 });

reset();
check("a thread without a message of its own: left alone", C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "x", type: 11, auto_archive_duration: 1440 })), "");
check("... nobody asked, nothing owed", [pt.seen.length, warned(/switched off and on|refused/)], [0, false]);
check("a thread made from a message: not a route of these checks", C.http("req:POST /channels/:id/messages/:id/threads", "/channels/5/messages/9/threads", 0, JSON.stringify({ name: "secret" })), "");

reset();
check("a forum post whose protecting listener never answers: refused after its time", post("hang on"), "{}");
check("... the note says it took too long", toasts, ["Post not made: Guard (protects secrets) took too long. Try again."]);

reset();
off.add("Guard"); C.syncOne("Guard");
check("the protecting plugin off: the post goes as it is", post("my secret"), "");
off.delete("Guard"); C.syncOne("Guard");

// (should the Enter hook see a forum post's text: what ran there counts, as for a message)
reset();
check("Enter on a forum post's text: the listeners run there", C.preSend("enter secret teh", "5"), "");
const atEnter = pt.seen.length, ordinaryAtEnter = pt.ordinary;
check("... and its request has what they did, without asking them again",
    [out(post("enter secret teh")).message.content, pt.seen.length - atEnter, pt.ordinary - ordinaryAtEnter], ["enter ***** the", 0, 0]);

// ---- slash commands ------------------------------------------------------------------------------
reset();
check("a slash command: each text option is checked, in subcommands too", command([{ type: 1, name: "add", options: [text("text", "hello teh"), { type: 4, name: "n", value: 3 }] }]), "");
check("... as a message's text, with options.command saying where",
    pt.seen, [{ channelId: "7", content: "hello teh", command: { name: "tag add", option: "text" }, files: false }]);
check("... ordinary listeners aren't asked (as in Vencord), and nothing is changed", pt.ordinary, 0);

reset();
check("a protecting listener would change an option's text: the command is refused, not changed", command([text("text", "my secret")]), "{}");
check("... with a note that names it and says why",
    toasts, ["Command not sent: Guard (protects secrets) would change what was typed into the command (it goes to the bot as typed). Change the text."]);
reset();
check("a protecting listener cancels a command: refused", command([text("a", "fine"), text("b", "veto")]), "{}");
check("... each text option was asked in turn", [pt.seen.map(s => s.content), toasts], [["fine", "veto"], ["Command not sent: Guard cancelled it. Try again."]]);
reset();
check("a protecting listener fails on a command: refused", command([text("a", "break")]), "{}");
check("... the note says so", toasts, ["Command not sent: Guard (protects secrets) failed. Try again."]);
reset();
check("the first text refused: the ones after it aren't asked", [command([text("a", "veto"), text("b", "fine")]), pt.seen.length], ["{}", 1]);

reset();
check("a command without text options: left alone", command([{ type: 4, name: "n", value: 1 }, { type: 5, name: "b", value: true }]), "");
check("a command's suggestions while it is typed (type 4): not checked", C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 4, data: { name: "tag", options: [{ type: 3, name: "text", value: "my secret", focused: true }] } })), "");
check("a button (type 3) and a bot's form (type 5): not checked", [
    C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 3, data: { custom_id: "x", component_type: 2 } })),
    C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 5, data: { custom_id: "m", components: [{ type: 1, components: [{ type: 4, custom_id: "t", value: "my secret" }] }] } })),
], ["", ""]);
check("... nobody asked, nothing owed", [pt.seen.length, toasts.length, warned(/refused|switched off and on/)], [0, 0, false]);
reset();
check("a command whose body the core can't see (a stream): goes out (it can't be held), logged once", [C.http(COMMAND, "/interactions", 0, ""), C.http(COMMAND, "/interactions", 0, ""),
    logs.filter(([l, t]) => l === "warn" && /can't see went out unchecked/.test(t)).length], ["", "", 1]);
reset();
{
    const odd = (body, raw) => C.http(COMMAND, "/interactions", 0, raw ?? JSON.stringify(body));
    const cmd = options => ({ type: 2, channel_id: "7", data: { name: "tag", options } });
    check("a command in a shape Cinder doesn't know: held while a protecting plugin is on (an option without a type, a text that isn't text, not JSON, payload_json)", [
        odd(cmd([{ name: "text", value: "my secret" }])), odd(cmd([{ type: "3", name: "text", value: "my secret" }])),
        odd(cmd([{ type: 3, name: "text", value: 7 }])), odd(null, "--x\r\nmy secret"), odd({ payload_json: "{}" })], ["{}", "{}", "{}", "{}", "{}"]);
    const lines = logs.filter(([l, t]) => l === "warn" && /shape Cinder doesn't know/.test(t)).map(([, t]) => t);
    check("... logged once per kind, with the kind only, never what was typed", [lines.some(t => /an option without a known type/.test(t)), lines.some(t => /my secret|--x/.test(t))], [true, false]);
    check("... with a note", toasts[0], "Command not sent: Guard (protects secrets) couldn't check it (a shape Cinder doesn't know). Try again.");
    check("... nothing typed in any log line or note", [...logs.map(([, t]) => t), ...toasts].filter(t => /my secret|--x/.test(String(t))), []);
    reset();
    check("JSON null as a command or a forum post: held", [C.http(COMMAND, "/interactions", 0, "null"), C.http(THREAD, "/channels/5/threads", 0, "null")], ["{}", "{}"]);
    reset();
    check("a forum post with its text beside the message, not in it: held", C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "t", content: "my secret" })), "{}");
    check("... a thread with only a name (no message): left alone", C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "t", type: 11 })), "");
    reset();
    check("a forum post whose body the core can't see (a stream): goes out (it can't be held), logged once", [C.http(THREAD, "/channels/5/threads", 0, ""),
        C.http(THREAD, "/channels/5/threads", 0, ""), logs.filter(([l, t]) => l === "warn" && /forum post whose body Cinder can't see/.test(t)).length], ["", "", 1]);
    reset();
    // Empty fields carry no text, however an encoder writes them (left out, null, "", []).
    const sub = options => cmd([{ type: 1, name: "add", options }]);
    check("empty fields go: a command or a subcommand with options null, a text option with value null or none",
        [odd(cmd(null)), odd(sub(null)), odd(cmd([{ type: 3, name: "t", value: null }])), odd(cmd([{ type: 3, name: "t" }]))], ["", "", "", ""]);
    check("... a thread without a message, its message fields null or empty", [
        C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "t", content: null, attachments: [] })),
        C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "t", content: "", sticker_ids: null, embeds: [], message_reference: null }))], ["", ""]);
    check("... nobody asked, no note, no line", [pt.seen.length, toasts, warned(/shape Cinder doesn't know/)], [0, [], false]);
    reset();
    check("an option of a type Discord adds later: goes with a number, a boolean or nothing in it, held with a text",
        [odd(cmd([{ type: 12, name: "n", value: 5 }])), odd(cmd([{ type: 12, name: "b", value: true }])), odd(cmd([{ type: 12, name: "e" }])),
            odd(cmd([{ type: 12, name: "s", value: "my secret" }])), odd(cmd([{ type: 12, name: "g", options: [] }]))], ["", "", "", "{}", "{}"]);
    reset();
    // Shapes Phoenix isn't known to send, with nothing in them known to be a text: they go, one line.
    check("a list as a post's or a command's body, a post or a message inside payload_json: they go, with one line each",
        [C.http(THREAD, "/channels/5/threads", 0, "[]"), C.http(COMMAND, "/interactions", 0, "[1]"), C.http(COMMAND, "/interactions", 0, "[2]"),
            C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "t", payload_json: "{}" })),
            C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "hi", payload_json: "{}" })) === "{}",
            logs.filter(([l, t]) => l === "warn" && /went out unchecked/.test(t)).map(([, t]) => t.replace(/^\[MessageEvents\] /, ""))],
        ["", "", "", "", false, ["a forum post in a shape Cinder doesn't know (a list): went out unchecked",
            "a slash command in a shape Cinder doesn't know (a list): went out unchecked",
            "a forum post in a shape Cinder doesn't know (a post inside payload_json): went out unchecked",
            "a message in a shape Cinder doesn't know (a message inside payload_json): went out unchecked"]]);
}

reset();
check("a command without files: props.hasAttachments is false", [command([text("t", "pic")]), pt.seen[0].files], ["", false]);
reset();
off.add("Guard"); C.syncOne("Guard");
check("the protecting plugin off: the command goes as it is", command([text("text", "my secret")]), "");
off.delete("Guard"); C.syncOne("Guard");

// ---- AnonymiseFileNames: a post's and a command's files are named as a message's ------------------
reset();
off.delete("AnonymiseFileNames"); off.add("Guard"); C.syncOne("AnonymiseFileNames"); C.syncOne("Guard");
Anon.settings.store.anonymiseByDefault = true;
Anon.settings.store.method = 1; Anon.settings.store.consistent = "image";
{
    const slot = out(C.http(SLOT, "/channels/5/attachments", 0, JSON.stringify({ files: [{ filename: "holiday.png", id: "0", file_size: 1 }] })));
    const made = slot.files[0].filename;
    const p = out(post("look", { attachments: [{ id: "0", filename: "holiday.png", uploaded_filename: "x/" + made }] }));
    check("a forum post's file goes by the made-up name of its upload", [made !== "holiday.png", p.message.attachments[0].filename], [true, made]);
    const slot2 = out(C.http(SLOT, "/channels/7/attachments", 0, JSON.stringify({ files: [{ filename: "report.pdf", id: "0", file_size: 1 }] })));
    const c = out(C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 2, channel_id: "7", nonce: "78",
        data: { name: "upload", options: [{ type: 11, name: "file", value: 0 }], attachments: [{ id: "0", filename: "report.pdf", uploaded_filename: "y/" + slot2.files[0].filename }] } })));
    check("a slash command's file goes by the made-up name of its upload", [slot2.files[0].filename !== "report.pdf", c.data.attachments[0].filename], [true, slot2.files[0].filename]);
    check("... the rest of the command as it was", [c.data.options, c.type, c.channel_id], [[{ type: 11, name: "file", value: 0 }], 2, "7"]);
}
off.add("AnonymiseFileNames"); off.delete("Guard"); C.syncOne("AnonymiseFileNames"); C.syncOne("Guard");

// ---- a protecting plugin switched on but not running: its send listener (a field) counts here too --
reset();
off.delete("Broken"); C.syncOne("Broken");
check("a protecting plugin whose start failed: a forum post and a command are held back",
    [post("hello"), command([text("a", "hello")]), toasts.length > 0], ["{}", "{}", true]);
reset();
check("... but not what it doesn't check: a button, a form, suggestions, a thread without a message",
    [C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 3, data: { custom_id: "x", component_type: 2 } })),
        C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 5, data: { custom_id: "m", components: [] } })),
        C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 4, data: { name: "tag", options: [{ type: 3, name: "t", value: "x", focused: true }] } })),
        C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "x", type: 11 })), toasts],
    ["", "", "", "", []]);
check("... nor empty fields: a command without options, a thread without a message with its fields null",
    [C.http(COMMAND, "/interactions", 0, JSON.stringify({ type: 2, data: { name: "tag", options: null } })),
        C.http(THREAD, "/channels/5/threads", 0, JSON.stringify({ name: "x", content: null, attachments: [] })), toasts], ["", "", []]);
reset();
check("... messages and edits with text still are: a message that isn't plain JSON, an edit whose text isn't text",
    [C.http(SEND, "/channels/1/messages", 0, "--x\r\nhello"), C.http(EDIT, "/channels/1/messages/2", 0, JSON.stringify({ content: 7 }))], ["{}", "{}"]);
check("... an edit without text (only hiding embeds) goes", C.http(EDIT, "/channels/1/messages/2", 0, JSON.stringify({ flags: 4 })), "");
off.add("Broken"); C.syncOne("Broken");
check("... switched off: they go (checked by the plugins that are running)", [out(post("hello")).message?.content, command([text("a", "hello")])], ["hello", ""]);

// ---- messages are as before -------------------------------------------------------------------------
reset();
check("an ordinary message: the protecting and the ordinary listeners, as before",
    [out(C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "a secret teh", tts: false, nonce: "5" }))).content, pt.ordinary], ["a ***** the", 1]);

// ---- a message or an edit in a shape Cinder doesn't know: held as a post or a command is ----------
reset();
{
    const send = raw => C.http(SEND, "/channels/1/messages", 0, raw), edit = raw => C.http(EDIT, "/channels/1/messages/2", 0, raw);
    check("a message that isn't a JSON object: held (not JSON, null, a list)", [send("--x\r\nmy secret"), send("null"), send("[1]")], ["{}", "{}", "{}"]);
    check("... with a note", toasts[0], "Not sent: Guard (protects secrets) couldn't check it (a shape Cinder doesn't know). Try again.");
    check("an edit whose text isn't text: held", [edit(JSON.stringify({ content: 7 })), toasts.at(-1)],
        ["{}", "Edit not saved: Guard (protects secrets) couldn't check it (a shape Cinder doesn't know). Try again."]);
    check("... logged by kind, never what was typed", [warned(/a message in a shape Cinder doesn't know \(not plain JSON\)/),
        warned(/an edit in a shape Cinder doesn't know \(a text that isn't text\)/), [...logs.map(([, t]) => t), ...toasts].filter(t => /my secret|--x/.test(t))], [true, true, []]);
    reset();
    check("an edit without text (only hiding embeds, content missing or null) and a stream message: they go",
        [edit(JSON.stringify({ flags: 4 })), edit(JSON.stringify({ content: null, flags: 4 })), send(""), toasts], ["", "", "", []]);
    reset();
    // Phoenix's own messages, as its encoder makes them: never odd.
    const normal = [
        { content: "a reply", nonce: "1", tts: false, flags: 0, message_reference: { message_id: "9", channel_id: "1", fail_if_not_exists: false }, allowed_mentions: { parse: ["users"], replied_user: true } },
        { content: "", nonce: "2", tts: false, flags: 0, attachments: [{ id: "0", filename: "a.png", uploaded_filename: "x/a.png" }] },
        { content: "", nonce: "3", tts: false, flags: 0, sticker_ids: ["5"] },
        { content: "", nonce: "4", tts: false, flags: 0, poll: { question: { text: "q" }, answers: [{ poll_media: { text: "a" } }], duration: 24, allow_multiselect: false, layout_type: 1 } },
        { content: "", nonce: "5", tts: false, flags: 0, message_reference: { type: 1, message_id: "9", channel_id: "3", guild_id: "4" } },
        { content: "", nonce: "6", tts: false, flags: 8192, attachments: [{ id: "0", filename: "voice-message.ogg", uploaded_filename: "x/v.ogg", duration_secs: 2.5, waveform: "AAAA" }] },
    ];
    const r = normal.map(b => send(JSON.stringify(b)));
    check("Phoenix's own messages (a reply, a file, a sticker, a poll, a forward, a voice message): never held as odd",
        [r.filter(x => x === "{}").length, toasts, warned(/shape Cinder doesn't know/), pt.seen.length], [0, [], false, 6]);
    reset();
    check("... nor an edit of one", [edit(JSON.stringify({ content: "fixed" })), edit(JSON.stringify({ content: "x", attachments: [] })), toasts], ["", "", []]);
}

done();
