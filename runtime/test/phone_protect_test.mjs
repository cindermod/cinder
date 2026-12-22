// What a protecting plugin did is never lost by what comes after it: a caption that gets too long, nonsense, a file
// that disappears. And a file has the same name in its upload and in its message, whatever comes first.
import { startPhone } from "./phone.mjs";
import { api, http, PATH } from "./phone_http.mjs";
import { check, done, ok } from "./harness.mjs";

const ACTIONS = "actions/MessageActionCreators.tsx", CHAT = "modules/chat_input/native/ChatInput.tsx", TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
const MINE = "my name.png", LONG = "x".repeat(2001);
async function begin({ plugins = ["anonymiseFileNames"], settings = {}, ...options } = {}) {
    const server = api(), sent = [], toasts = [];
    const p = await startPhone({ plugins, settings: { AnonymiseFileNames: { method: 0, randomisedLength: 12 }, ...settings }, ...options, discord: {
        ...server.modules,
        [ACTIONS]: () => ({ default: { _sendMessage() { }, sendMessage(...a) { sent.push(["send", a[1], a[3]]); return "sent"; }, editMessage(...a) { sent.push(["edit", a[2]]); }, getSendMessageOptions() { } } }),
        [CHAT]: [() => ({ chatInputHandleSendText() { } }), [ACTIONS]],
        [TOAST]: () => ({ showToast(t) { toasts.push(t.text); } }),
    } });
    const actions = p.discord.r(ACTIONS).default, events = p.shim("@api/MessageEvents");
    const rest = async () => { for (let i = 0; i < 12; i++) { await p.settle(); await new Promise(r => setImmediate(r)); } };
    return {
        p, server, sent, toasts, rest,
        listen: f => events.addMessagePreSendListener(f), listenEdit: f => events.addMessagePreEditListener(f),
        // One that protects something, as a plugin of its own.
        protect(name, more) { const plugin = p.C.definePlugin({ name, description: "", authors: [], protects: "x", ...more }); plugin.started = true; for (const h of p.C.pluginHooks) if (h.start) p.C.runAs(name, h.start, h, plugin); return plugin; },
        // What goes out: { text, names, options } or "held".
        async send(content, files = [{ filename: MINE }], options = {}) {
            const n = sent.length;
            actions.sendMessage("1", { content }, true, { attachmentsToUpload: files, ...options });
            await rest();
            return sent.length > n ? { text: sent.at(-1)[1].content, names: files.map(f => f.filename), options: sent.at(-1)[2] } : "held";
        },
        async edit(content) { const n = sent.length; actions.editMessage("1", "2", { content }); await rest(); return sent.length > n ? sent.at(-1)[1].content : "held"; },
        async upload(...names) {
            const r = http(p).post({ url: "/channels/1/attachments", body: { files: names.map((filename, i) => ({ filename, file_size: 5, id: String(i) })) } }).then(() => server.sent.at(-1).body.files.map(f => f.filename), () => "held");
            await rest();
            return await r;
        },
    };
}
const other = name => /^[a-z0-9]{12}\.png$/.test(name);
const BAD = [["too long", m => { m.content = LONG; }], ["empty", m => { m.content = " "; }], ["no text", m => { m.content = { a: 1 }; }]];

{   // ---- a caption that can't be sent ----
    for (const [what, spoil] of BAD) for (const later of [false, true]) {
        const b = await begin();
        b.listen((_, m) => { m.content += " one"; });
        b.listen(later ? async (_, m) => { await null; spoil(m); } : (_, m) => { spoil(m); });
        const r = await b.send("hello");
        check(`${what}${later ? ", later" : ""}: the last text that can be sent, and the file's other name`, [r.text, r.names.every(other)], ["hello one", true]);
    }
    const b = await begin();
    b.listen((_, m) => { m.content = LONG; });
    b.listen((_, m) => { m.content = m.content.slice(0, 5); });
    check("one that shortens it again is right", (await b.send("hello")).text, "xxxxx");
    const nitro = "y".repeat(2001);
    const c = await begin();
    c.listen((_, m) => { m.content += "y".repeat(1999); });
    check("4000 for an account that can", [(await c.send(nitro)).text.length], [4000]);
    ok("counted, without a word of the text", c.p.outcomes.every(w => !/y{5}/.test(w)) && !c.p.log.some(l => /y{5}|hello/.test(l)));
}
{   // ---- a real plugin that makes it too long: TextReplace ----
    const b = await begin({ plugins: ["anonymiseFileNames", "textReplace"], settings: { TextReplace: { stringRules: [{ id: "1", name: "", find: "omw", replace: LONG, onlyIfIncludes: "" }], regexRules: [] } } });
    const r = await b.send("omw", [{ filename: MINE }, { filename: "second.png" }], { messageReference: { channel_id: "1", message_id: "9" }, stickerIds: ["7"], allowedMentions: { parse: [], replied_user: false }, flags: 4096 });
    check("as typed, both files with another name", [r.text, r.names.every(other), new Set(r.names).size], ["omw", true, 2]);
    check("the reply, the sticker and the marks stay", [r.options.messageReference.message_id, r.options.stickerIds, r.options.allowedMentions.replied_user, r.options.flags], ["9", ["7"], false, 4096]);
    check("a file without text", [(await b.send("", [{ filename: MINE }])).names.every(other)], [true]);
    check("an edit that gets too long stays as typed", await b.edit("omw"), "omw");
}
{   // ---- whole requests, not only the text ----
    for (const [what, spoil] of [["loses the files", x => ({ ...x, attachments: [] })], ["loses their names", x => ({ ...x, attachments: x.attachments.map(({ id }) => ({ id })) })], ["mixes them up", x => ({ ...x, attachments: [...x.attachments].reverse() })], ["is no message", () => 5], ["is a list", () => []]]) {
        const b = await begin();
        b.p.shim("@api/Http").addHttpInterceptor("request", "POST /channels/:id/messages", spoil);
        const r = await b.send("hello", [{ filename: MINE }, { filename: "b.jpg" }]);
        check(`a plugin's request that ${what}`, [r.text, other(r.names[0]), /^[a-z0-9]{12}\.jpg$/.test(r.names[1])], ["hello", true, true]);
    }
    for (const [what, spoil] of [["loses the files", x => ({ ...x, files: [] })], ["loses their names", x => ({ files: x.files.map(({ id }) => ({ id })) })], ["is no upload", () => "x"]]) {
        const b = await begin();
        b.p.shim("@api/Http").addHttpInterceptor("request", "POST /channels/:id/attachments", spoil);
        check(`an upload that ${what}`, (await b.upload(MINE, "b.png")).every(other), true);
    }
}
{   // ---- a protecting plugin that makes something that can't be sent: held, with the draft ----
    for (const [what, more] of [["a listener", { onBeforeMessageSend(_, m) { m.content = LONG; } }], ["a request", { httpRequest: { "POST /channels/:id/messages": x => ({ ...x, content: LONG }) } }]]) {
        const b = await begin();
        b.protect("Guard", more);
        const files = [{ filename: MINE }];
        check(`${what}: held, the file as it was`, [await b.send("hello", files), files[0].filename], ["held", MINE]);
    }
    const b = await begin();
    b.protect("Guard", { onBeforeMessageEdit(_, __, m) { m.content = LONG; } });
    check("an edit: held", await b.edit("hello"), "held");
    // What it made stays when an ordinary one spoils it.
    const c = await begin();
    c.protect("Guard", { onBeforeMessageSend(_, m) { m.content = m.content.replace("secret", "***"); }, onBeforeMessageEdit(_, __, m) { m.content = m.content.replace("secret", "***"); } });
    c.listen((_, m) => { m.content = LONG; });
    c.listenEdit((_, __, m) => { m.content = LONG; });
    check("what it protected in a text and in an edit stays", [(await c.send("a secret")).text, await c.edit("a secret")], ["a ***", "a ***"]);
}
{   // ---- one name for the upload and the message ----
    const spoiled = async () => { const b = await begin(); b.listen((_, m) => { m.content = LONG; }); return b; };
    let b = await spoiled();
    const [up] = await b.upload(MINE);
    check("the upload first", [other(up), (await b.send("hi")).names], [true, [up]]);
    check("sent once more, for example after an error", (await b.send("hi")).names, [up]);
    b = await spoiled();
    const { names } = await b.send("hi", [{ filename: MINE }, { filename: "b.png" }]);
    check("the message first: the upload keeps its names", [await b.upload(...names), await b.upload(...names)], [names, names]);
    const mixed = await b.upload(names[0], "new.png");
    const asked = [];
    b.p.shim("@api/Http").addHttpInterceptor("request", "POST /channels/:id/attachments", x => { asked.push(x?.files?.length); });
    await b.upload(...names);
    check("plugins aren't asked about an upload that has all its names", asked, []);
    check("one of them is new", [mixed[0] === names[0], other(mixed[1]), mixed[1] !== names[1]], [true, true, true]);
    check("in another channel the same name is another file", other((await b.upload("other.png"))[0]), true);

    // Sent again by Discord, after an error: the files have their names already.
    b = await begin();
    const again = [{ filename: MINE }];
    const [one] = (await b.send("hi", again)).names;
    check("a file that has its name keeps it", [(await b.send("hi", again)).names, (await b.send("hi", again, { location: "explicit_retry" })).names, await b.upload(one)], [[one], [one], [one]]);

    // The same name later, for another file.
    b = await begin();
    const [then] = await b.upload(MINE);
    await b.send("hi");
    const [now] = await b.upload(MINE);
    check("another file of the same name gets a name of its own", [now !== then, (await b.send("hi")).names], [true, [now]]);
    b.p.saved.set("Cinder.changeMessages", "false");
    check("and none when message changes are off", [await b.upload(MINE), (await b.send("hi")).names], [[MINE], [MINE]]);
    b.p.saved.delete("Cinder.changeMessages");
    await b.upload(MINE);
    await b.send("hi");
    b.p.setPlugin("AnonymiseFileNames", false);
    await b.rest();
    check("nor when the plugin is off", [await b.upload(MINE), (await b.send("hi")).names], [[MINE], [MINE]]);

    b = await begin();
    const [waiting] = await b.upload(MINE);
    b.p.setPlugin("AnonymiseFileNames", false);
    await b.rest();
    check("switched off after the upload: the message still says what the upload said", (await b.send("hi")).names, [waiting]);
    b = await begin();
    const [stays] = await b.upload(MINE), late = [{ filename: MINE }];
    b.p.setPlugin("AnonymiseFileNames", false);
    await b.rest();
    await b.send("hi", late);
    late[0].filename = MINE.replace(/\.\w+$/, ".webp");   // Discord names it anew after converting it
    check("and Discord naming the file anew afterwards changes only the ending", late[0].filename, stays.replace(/\.\w+$/, ".webp"));

    b = await begin();
    const [as] = await b.upload("IMG_1.jpg"), converted = [{ filename: "IMG_1.heic", uploadedFilename: `5d1f/${as}` }];
    b.p.setPlugin("AnonymiseFileNames", false);
    await b.rest();
    check("converted before the upload, and the message has the old name: found by what it was uploaded as", (await b.send("hi", converted)).names, [as]);

    // What Discord sends without a text of the user: only the names, never the text.
    for (const location of ["explicit_retry", "voice_message", "activity_share"]) {
        b = await begin();
        const seen = [];
        b.listen((_, m) => { seen.push(m.content); m.content = "changed"; });
        const r = await b.send("a link", [{ filename: "voice-message.ogg" }], { location });
        check(`${location}: the text stays, the names agree`, [r.text, await b.upload(...r.names)], ["a link", r.names]);
        check(`${location}: plugins don't see the text`, seen, [""]);
        ok(`${location}: and are other ones`, /^[a-z0-9]{12}\.ogg$/.test(r.names[0]));
    }
    // Message changes switched off: neither gets another name.
    b = await begin();
    b.p.saved.set("Cinder.changeMessages", "false");
    check("switched off by the user: both keep theirs", [await b.upload(MINE), (await b.send("hi")).names], [[MINE], [MINE]]);
    b.p.saved.delete("Cinder.changeMessages");
    b = await begin();
    const [before] = await b.upload(MINE);
    b.p.saved.set("Cinder.changeMessages", "false");
    check("switched off in between: the message says what the upload said", (await b.send("hi")).names, [before]);
}
{   // ---- an answer that makes no sense, from a fault of ours ----
    for (const answer of [{ body: { attachments: [] } }, { body: { content: 5 } }, { body: LONG }, { body: null }, 7]) {
        const b = await begin();
        const from = b.p.host.from;
        b.p.host.from = (s, id, name, args) => id === "message.send" ? JSON.stringify(answer) : from(s, id, name, args);
        check(`${JSON.stringify(answer).slice(0, 30)}: held`, await b.send("hello"), "held");
        b.p.setPlugin("AnonymiseFileNames", false);
        check("with nothing to protect it goes out as typed", (await b.send("hello")).names, [MINE]);
    }
    // The runtime's own answer: the same rule.
    const c = await begin(), http = c.p.C.http;
    c.p.C.http = (key, ...a) => key.startsWith("req:POST /channels/:id/messages") ? JSON.stringify({ content: LONG, tts: false, attachments: [{ id: "0", filename: "x.png" }] }) : http(key, ...a);
    check("the runtime's own answer can't be sent: held", await c.send("hello"), "held");
    c.p.setPlugin("AnonymiseFileNames", false);
    check("and with nothing to protect as typed", (await c.send("hello")).text, "hello");
    const b = await begin(), from = b.p.host.from;
    b.p.host.from = (s, id, name, args) => name === ":ask" && id === "http.request" ? void globalThis.__link.send(s, id, ":asked", JSON.stringify([JSON.parse(args)[0], { body: [1] }])) : from(s, id, name, args);
    check("an upload: not sent", await b.upload(MINE), "held");
    b.p.setPlugin("AnonymiseFileNames", false);
    await b.rest();
    check("and sent as it is once the plugin is off", await b.upload(MINE), [MINE]);
}
{   // ---- gateway handlers: one that throws leaves nothing behind ----
    const { p } = await begin(), add = p.shim("@api/Gateway").addGatewayInterceptor, seen = [];
    const run = () => { const r = p.C.intercept("MESSAGE_CREATE", JSON.stringify({ d: { id: "1", content: "own", list: [1] } })); return r && JSON.parse(r).d; };
    add("MESSAGE_CREATE", d => { d.content = "half"; d.list.push(2); throw Error("x"); });
    add("MESSAGE_CREATE", d => { seen.push(structuredClone(d)); });
    check("the next one sees Discord's own, and Discord gets it", [run(), seen.pop()], ["", { id: "1", content: "own", list: [1] }]);
    add("MESSAGE_CREATE", d => ({ ...d, content: "good" }));
    add("MESSAGE_CREATE", d => { d.content = "half"; delete d.id; throw Error("x"); });
    add("MESSAGE_CREATE", d => { const x = { ...d }; x.self = x; return x; });
    add("MESSAGE_CREATE", d => { seen.push(structuredClone(d)); });
    check("what one before it made stays", [run(), seen.pop()], [{ id: "1", content: "good", list: [1] }, { id: "1", content: "good", list: [1] }]);
}
done();
