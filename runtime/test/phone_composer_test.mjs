// composer.text, composer.refuse and putting back a cancelled message, with the plugins' normal files.
import { startPhone } from "./phone.mjs";
import { makeBox, PATHS } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const round = async p => { for (let i = 0; i < 4; i++) await p.settle(); };
const start = async (options = {}) => {
    const box = makeBox(), d = makeDiscord(), system = others(options.system);
    for (const id of ["composer.text", "composer.refuse", "commands", "slot.chatbar", "wait"]) delete system[id];
    const p = await startPhone({ ...options, system, discord: { ...d.files, ...box.files, ...options.files } });
    p.C.setSelected("1");
    p.crossed = [];
    p.host.from = (from => (s, id, name, args) => { p.crossed.push(`${id} ${name} ${args}`); return from(s, id, name, args); })(p.host.from);
    return { box, d, p };
};
const N = () => globalThis.__native;
const OMW = { TextReplace: { stringRules: [{ id: "1", name: "", find: "omw", replace: "omw home", onlyIfIncludes: "" }], regexRules: [] } };

{   // ---- the text in the box ----
    const { box, p } = await start();
    check("ready", [p.state("composer.text"), p.state("composer.refuse"), p.failed], ["yes", "yes", []]);
    check("no box on screen", [N().draftText(), N().appendDraftText("x"), N().replaceDraftText("", "x")], ["", false, false]);
    const other = await start();
    const chat = other.box.open(other.p, "1");
    chat.type("a private text");
    await other.p.settle();
    ok("nobody asked for the text: it isn't told", !other.p.crossed.join().includes("private"));

    const { DraftStore, DraftType } = other.p.shim("@webpack/common"), { insertTextIntoChatInputBox } = other.p.shim("@utils/discord");
    let changes = 0;
    DraftStore.addChangeListener(() => changes++);
    DraftStore.getDraft("1", DraftType.ChannelMessage);
    await other.p.settle();
    check("then the plugin has it", [DraftStore.getDraft("1", DraftType.ChannelMessage), changes > 0, DraftStore.getDraft("2", DraftType.ChannelMessage)], ["a private text", true, ""]);
    insertTextIntoChatInputBox(" and more");
    await other.p.settle();
    check("text is added", chat.text(), "a private text and more");
    chat.type("hello");
    await other.p.settle();
    check("replaced when it is what the plugin saw", [N().replaceDraftText("something else", "x"), N().replaceDraftText("hello", "HELLO")], [false, true]);
    chat.type("hello you");   // typed before the client came to it
    await other.p.settle();
    check("not over what was typed meanwhile", chat.text(), "hello you");
    N().replaceDraftText("hello you", "HELLO");
    await other.p.settle();
    check("else it is", chat.text(), "HELLO");
    other.box.drafts.set("2", "another text");
    chat.go("2");
    await other.p.settle();
    ok("the box of the other channel is known", other.p.crossed.at(-1).includes("another text"));
    check("another channel's box isn't this one's", N().draftText(), "");
    other.p.C.setSelected("2");
    check("unless it is open", N().draftText(), "another text");
    const again = other.p.startDiscord({ ...other.d.files, ...makeBox().files });
    check("Discord starts again: no box", [N().draftText(), N().appendDraftText("x")], ["", false]);
    other.p.host.disconnect(again.session);
    chat.root.unmount();
    await other.p.settle();
    check("the chat is closed", [N().draftText(), N().appendDraftText("x")], ["", false]);
    ok("nothing of it in the log", !other.p.log.join().includes("private") && !other.p.log.join().includes("HELLO"));
    void box;
}
{   // ---- refused: ShowHiddenChannels' own field, on a small plugin ----
    const { box, p } = await start();
    const chat = box.open(p, "1");
    chat.type("one"); chat.send();
    check("nobody refuses anything: sent at once", box.sent.map(s => s[1].content), ["one"]);
    ok("and nobody is asked", !p.crossed.some(c => c.startsWith("composer.refuse")));

    const asked = [];
    let answer = true;
    p.C.definePlugin({ name: "Refuser", refuseSend(channelId, text) { asked.push([channelId, text]); return answer; }, required: true });
    p.C.syncOne("Refuser");
    await p.settle();
    box.uploads.set("1", [{ filename: "a.png" }]);
    box.replies.set("1", { channel: { id: "1" }, message: { id: "9" }, shouldMention: true });
    chat.type("no"); chat.send();
    chat.send();   // a second tap while it is decided
    await round(p);
    check("refused, asked once", [asked, box.sent.length], [[["1", "no"]], 1]);
    check("text, files and reply are still there", [chat.text(), box.drafts.get("1"), box.uploads.get("1"), box.replies.get("1").message.id], ["no", "no", [{ filename: "a.png" }], "9"]);
    p.discord.fire(60000);
    await round(p);
    check("also later", box.sent.length, 1);

    answer = false;
    chat.send();
    await round(p);
    check("allowed: sent once, and the box is empty", [box.sent.length, box.sent[1][1].content, box.sent[1][2].attachmentsToUpload.length, chat.text(), box.uploads.has("1")], [2, "no", 1, "", false]);

    // The user goes on typing while a plugin decides.
    chat.type("first"); chat.send();
    chat.type("first and more");
    await round(p);
    check("what was typed meanwhile stays, also as a draft", [box.sent[2][1].content, chat.text(), box.drafts.get("1")], ["first", " and more", " and more"]);
    chat.type("here"); chat.send();
    box.drafts.set("2", "here too");
    chat.go("2");
    await round(p);
    check("and so does the box of another channel", [box.sent[3].slice(0, 2).map(x => x.content ?? x), chat.text()], [["1", "here"], "here too"]);
    check("and its draft", [box.drafts.get("2"), box.drafts.get("1")], ["here too", undefined]);

    // The runtime is busy, or fails: that is no refusal.
    const from = p.host.from;
    p.host.from = () => { };
    chat.type("slow"); chat.send();
    await round(p);
    check("held", box.sent.length, 4);
    p.discord.fire(1000);
    await round(p);
    check("not longer than a second", [box.sent.length, p.reports.filter(r => r === "refuse-late").length], [5, 1]);
    p.host.from = from;
    p.C.refuseSend = () => { throw Error("broken"); };
    chat.type("broken"); chat.send();
    await round(p);
    check("an error in Cinder", box.sent.length, 6);
}
{   // ---- a plugin cancels the message ----
    const { box, p } = await start();
    const chat = box.open(p, "1");
    let cancel = true, wait;
    p.C.definePlugin({ name: "Canceller", required: true, onBeforeMessageSend: () => wait ? wait.then(() => ({ cancel })) : { cancel } });
    p.C.syncOne("Canceller");
    await p.settle();
    const file = { filename: "a.png" }, reply = { channel: { id: "1" }, message: { id: "9" }, shouldMention: false };
    const fill = text => { box.uploads.set("1", [file]); box.replies.set("1", reply); chat.type(text); };
    const whole = () => [chat.text(), box.drafts.get("1"), box.uploads.get("1")?.length, box.replies.get("1")?.message.id];
    fill("text"); chat.send();
    check("cancelled: not sent, and everything is back in the box", [box.sent.length, whole()], [0, ["text", "text", 1, "9"]]);
    check("the reply as it was", box.replies.get("1").shouldMention, false);
    let decide;
    wait = new Promise(r => { decide = r; });
    fill("later"); chat.send();
    check("the box is empty while the plugin thinks, as always", whole(), ["", undefined, undefined, undefined]);
    chat.type("new text");
    decide();
    await round(p);
    check("cancelled later: in front of what was typed since", [box.sent.length, whole()], [0, ["later\nnew text", "later\nnew text", 1, "9"]]);
    wait = new Promise(r => { decide = r; });
    fill("with files"); chat.send();
    box.uploads.set("1", [{ filename: "new.png" }]); box.replies.set("1", { ...reply, message: { id: "10" } });
    decide();
    await round(p);
    check("files and a reply chosen since stay, with the message's own files", [box.uploads.get("1").map(f => f.filename), box.replies.get("1").message.id], [["a.png", "new.png"], "10"]);

    wait = new Promise(r => { decide = r; });
    box.uploads.clear(); box.replies.clear();
    chat.type("in channel 1"); chat.send();
    chat.go("2"); chat.type("in channel 2");
    decide();
    await round(p);
    check("from another channel: into that channel's draft", [chat.text(), box.drafts.get("1"), box.drafts.get("2")], ["in channel 2", "in channel 1", "in channel 2"]);
    chat.go("1");
    check("and there when you go back", chat.text(), "in channel 1");

    // A message that isn't from the box doesn't come back into it.
    wait = undefined;
    chat.type("mine");
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "forwarded" }, true, {});
    check("only what was in the box goes back there", [box.sent.length, chat.text()], [0, "mine"]);
    cancel = false;
    chat.send();
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "x" }, true, {});
    check("sent again when nobody minds", [box.sent.map(s => s[1].content), chat.text(), p.failed], [["mine", "x"], "", []]);
    cancel = true;
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "x" }, true, {});
    check("an old one doesn't come back either", chat.text(), "");
    box.upsell = true;
    chat.type("stopped by Discord"); chat.send();
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("2", { content: "x" }, true, {});
    check("nor one of another channel", [chat.text(), box.drafts.get("1")], ["", undefined]);
}
{   // ---- a Discord without it ----
    for (const [path, id] of [[PATHS.refs, "composer.text"], [PATHS.send, "composer.refuse"]]) {
        const { p } = await start({ files: { [path]: () => ({ default: undefined, chatInputHandleSendText: 5 }) } });
        check(`${id}: not there`, [p.state(id), p.failed], ["starting", []]);
    }
    // A box whose methods have other names: Discord's own works on.
    const { box, p } = await start({ files: { [PATHS.refs]: () => ({ default: ({ ref }) => { ref.current = {}; return { chatInputRef: { current: { getText: () => "" } } }; } }) } });
    box.open(p, "1");
    await p.settle();
    check("a box Cinder doesn't know", [N().draftText(), p.reports.filter(r => r === "box").length], ["", 1]);
}
{   // ---- a mention as Discord writes it into the box ----
    for (const loaded of [true, false]) {
        const { box, p } = await start({ files: {
            ...(loaded ? { "modules/autocompleter/native/AutocompleterUtils.tsx": () => ({ getMentionTextWithUser: (sign, user) => `${sign}${user.username}` }) } : {}),
            "stores/UserStore.tsx": () => ({ default: { getUser: id => id === "20" ? { id, username: "ann", discriminator: "0" } : undefined } }),
        } });
        const chat = box.open(p, "1");
        await round(p);
        p.shim("@utils/discord").insertTextIntoChatInputBox("<@20> and <@!21> ");
        await round(p);
        check(`the name, and an unknown user as they were${loaded ? "" : ", also before Discord's own function has loaded"}`, chat.text(), "@ann and <@!21> ");
    }
}
{   // ---- several that come back: in the order they were written, whichever is decided first ----
    const begin = async () => {
        const { box, p } = await start(), chat = box.open(p, "1"), waiting = new Map();
        let last = 1000;
        // The runtime decides in the order they were sent. The client doesn't count on it: some it holds by itself.
        p.host.from = (from => (s, id, name, args) => {
            if (id !== "message.send" || name !== "message") return from(s, id, name, args);
            const { body } = JSON.parse(args)[0], pending = ++last;
            waiting.set(body.content, cancel => globalThis.__link.send(s, id, "answer", JSON.stringify([pending, cancel ? { cancel } : {}])));
            return JSON.stringify({ pending });
        })(p.host.from);
        await p.settle();
        const actions = p.discord.r("actions/MessageActionCreators.tsx").default;
        return {
            box, p, chat, actions,
            write(text, reply) { box.uploads.set("1", [{ filename: `${text}.png` }]); if (reply) box.replies.set("1", { channel: { id: "1" }, message: { id: reply } }); chat.type(text); chat.send(); },
            async decide(text, cancel = true) { waiting.get(text)(cancel); waiting.delete(text); await round(p); },
            whole: () => [chat.text(), box.drafts.get("1"), box.uploads.get("1")?.map(f => f.filename)],
        };
    };
    const orders = a => a.length < 2 ? [a] : a.flatMap((x, i) => orders(a.filter((_, j) => j !== i)).map(rest => [x, ...rest]));
    for (const texts of [["one", "two"], ["one", "two", "three"], ["same\nline", "same", "same\nline too"]]) for (const order of orders(texts)) for (const typed of ["", "typed since"]) {
        const b = await begin();
        for (const t of texts) { b.write(t); await round(b.p); }
        if (typed) { b.chat.type(typed); b.box.uploads.set("1", [{ filename: "new.png" }]); }
        for (const t of order) await b.decide(t);
        const all = [...texts, ...(typed ? [typed] : [])].join("\n");
        check(`${JSON.stringify(order)}${typed && ", with new text"}`, [b.whole(), b.box.sent.length, b.p.failed], [[all, all, [...texts.map(t => `${t}.png`), ...(typed ? ["new.png"] : [])]], 0, []]);
    }
    // Written on while they come back.
    let b = await begin();
    for (const t of ["one", "two", "three"]) { b.write(t, `9${t}`); await round(b.p); }
    await b.decide("two");
    b.chat.type(`${b.chat.text()} and more\nnew`);
    await b.decide("three");
    await b.decide("one");
    check("what was added to one stays with it", b.chat.text(), "one\ntwo and more\nthree\nnew");
    check("the reply of the first", b.box.replies.get("1").message.id, "9one");
    b = await begin();
    for (const t of ["one", "two"]) { b.write(t, `9${t}`); await round(b.p); }
    await b.decide("one"); await b.decide("two");
    check("also when the first comes back first", b.box.replies.get("1").message.id, "9one");
    // The box writes a mention its own way.
    b = await begin();
    for (const t of ["<@5> one", "<@5> two"]) { b.write(t); await round(b.p); }
    const { current } = b.box.refs.chatInputRef, { setText } = current;
    current.setText = t => setText(t.replace(/<@5>/g, "@ann"));
    await b.decide("<@5> one"); await b.decide("<@5> two");
    check("texts that the box writes differently", b.chat.text(), "@ann one\n@ann two");
    // Sent again from the box, that text is no longer one that came back.
    b = await begin();
    for (const t of ["one", "two"]) { b.write(t); await round(b.p); }
    await b.decide("one");
    b.chat.send(); await round(b.p);
    await b.decide("one", false);
    b.chat.type("one");
    await b.decide("two");
    check("the same text, but typed since", b.chat.text(), "two\none");
    // Still in the box: not twice.
    b = await begin();
    b.actions.sendMessage("1", { content: "one" }, undefined, { location: "explicit_retry", attachmentsToUpload: [{ filename: "a.png" }] });
    await round(b.p);
    b.chat.type("one");
    await b.decide("");
    check("a text that is in the box already", b.chat.text(), "one");
    // One of them goes out.
    b = await begin();
    for (const t of ["one", "two", "three"]) { b.write(t); await round(b.p); }
    await b.decide("three"); await b.decide("two", false); await b.decide("one");
    check("one of them is allowed", [b.whole(), b.box.sent.map(s => s[1].content)], [["one\nthree", "one\nthree", ["one.png", "three.png"]], ["two"]]);
    // Held twice: written again after the one that still waits.
    b = await begin();
    b.write("one"); await round(b.p);
    b.write("two"); await round(b.p);
    await b.decide("one");
    b.chat.send(); await round(b.p);
    b.chat.type("new");
    for (const order of [["one", "two"], ["two", "one"]]) {
        for (const t of order) await b.decide(t);
        check(`held twice, ${order[0]} is decided first`, b.whole(), ["two\none\nnew", "two\none\nnew", ["two.png", "one.png"]]);
        // Both once more, in the same order as at the start: two, and then the one that was held before.
        b.write("two"); await round(b.p);
        b.write("one"); await round(b.p);
        b.chat.type("new");
    }
    for (const t of ["one", "two"]) await b.decide(t);
    // The user changes what came back: it is theirs, and what comes later goes before it.
    b = await begin();
    for (const t of ["one", "two"]) { b.write(t); await round(b.p); }
    await b.decide("one");
    b.chat.type("something else");
    await b.decide("two");
    check("changed by the user", b.chat.text(), "two\nsomething else");
    // Sent once more by Discord after an error, while another waits; and in a chat that isn't open.
    for (const order of [["again", "two"], ["two", "again"]]) {
        b = await begin();
        b.actions.sendMessage("1", { content: "again" }, undefined, { location: "explicit_retry", attachmentsToUpload: [{ filename: "again.png" }] });
        await round(b.p);
        b.write("two"); await round(b.p);
        b.chat.go("2");
        for (const t of order) await b.decide(t === "again" ? "" : t);
        check(`one that Discord sent again, ${order[0]} first, seen from another chat`, [b.box.drafts.get("1"), b.box.uploads.get("1").map(f => f.filename), b.chat.text()], ["again\ntwo", ["again.png", "two.png"], ""]);
    }
}
{   // ---- held for a protecting plugin: all of it is in the box again, and there is a way out ----
    const faults = {
        "the plugin fails": p => { p.C.plugins.find(x => x.name === "AnonymiseFileNames").httpRequest["POST /channels/:id/messages"] = () => { throw Error("broken"); }; },
        "Cinder doesn't answer": p => { p.host.from = (from => (s, id, name, args) => id === "message.send" ? undefined : from(s, id, name, args))(p.host.from); },
        "an answer without a text": p => { p.host.from = (from => (s, id, name, args) => id === "message.send" ? '{"body":{"attachments":[]}}' : from(s, id, name, args))(p.host.from); },
        "an answer that Discord wouldn't take": p => { p.C.http = (http => (key, ...a) => key.startsWith("req:POST /channels/:id/messages") ? JSON.stringify({ content: "x".repeat(2001), attachments: [] }) : http(key, ...a))(p.C.http); },
    };
    const outs = { "the plugin is switched off": p => p.setPlugin("AnonymiseFileNames", false), "message changes are switched off": p => p.saved.set("Cinder.changeMessages", "false") };
    for (const [what, fault] of Object.entries(faults)) for (const [out, act] of Object.entries(outs)) {
        const { box, p } = await start({ plugins: ["anonymiseFileNames"] });
        const chat = box.open(p, "1"), file = { filename: "my name.png" };
        const whole = () => [box.sent.length, chat.text(), box.drafts.get("1"), box.uploads.get("1")?.map(f => f.filename), box.replies.get("1")?.message.id];
        fault(p);
        box.uploads.set("1", [file]); box.replies.set("1", { channel: { id: "1" }, message: { id: "9" }, shouldMention: false });
        chat.type("look"); chat.send();
        await round(p);
        check(`${what}: held, with text, draft, file and reply`, whole(), [0, "look", "look", ["my name.png"], "9"]);
        chat.send();
        await round(p);
        check(`${what}: once more, the same`, whole(), [0, "look", "look", ["my name.png"], "9"]);
        // One that Discord sends once more, after an error, isn't lost either.
        chat.type(""); box.uploads.clear(); box.replies.clear();
        p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "look" }, undefined, { location: "explicit_retry", attachmentsToUpload: [file] });
        await round(p);
        check(`${what}: sent once more by Discord, it is in the box too`, whole().slice(0, 4), [0, "look", "look", ["my name.png"]]);
        box.replies.set("1", { channel: { id: "1" }, message: { id: "9" }, shouldMention: false });
        act(p);
        chat.send();
        await round(p);
        check(`${what}: ${out}, it goes out as it is, once`, [box.sent.map(([id, m, o]) => [id, m.content, o.attachmentsToUpload.map(f => f.filename), o.messageReference.message_id]), chat.text(), box.uploads.has("1")], [[["1", "look", ["my name.png"], "9"]], "", false]);
        check(`${what}: nothing failed`, p.failed, []);
    }
}
{   // ---- a protecting plugin is off after a crash: files wait for the user's word ----
    const file = () => ({ filename: "my name.png", resetState() { } });
    for (const choice of ["Try again", "Send anyway", "Switch it off"]) {
        const again = choice === "Try again";
        const { box, d, p } = await start({ plugins: ["anonymiseFileNames", "textReplace"], crashed: ["AnonymiseFileNames"], settings: OMW });
        const chat = box.open(p, "1"), setUploads = () => p.discord.r("actions/UploadAttachmentActionCreators.tsx").default.setUploads({ channelId: "1", uploads: [file()], draftType: 0 });
        chat.type("omw"); chat.send();
        await round(p);
        check("a message without files goes out", [box.sent.length, box.sent[0]?.[1].content, d.alerts.length], [1, "omw home", 0]);
        setUploads();
        chat.type("look"); chat.send();
        await round(p);
        check("one with files stays in the box", [box.sent.length, chat.text(), box.uploads.get("1")?.map(f => f.filename)], [1, "look", ["my name.png"]]);
        const [alert] = d.alerts;
        ok("the user is told why, and has all ways out", /^AnonymiseFileNames is on and protects file names, but it is off since Discord closed/.test(alert.text) && alert.buttons.map(b => b.text).join() === "Try again,Send anyway,Switch it off,Not now", JSON.stringify(alert));
        chat.send();
        await round(p);
        check("asked once while it is open", d.alerts.length, 1);
        alert.buttons.find(b => b.text === "Not now").onPress();
        await round(p);
        chat.send();
        await round(p);
        check("not now: it still waits", [box.sent.length, d.alerts.length, chat.text()], [1, 2, "look"]);
        chat.type("omw look");
        await round(p);
        d.alerts[1].buttons.find(b => b.text === "Not now").onPress();
        await round(p);
        chat.send();
        await round(p);
        d.alerts[2].buttons.find(b => b.text === choice).onPress();
        await round(p);
        await round(p);
        check(`${choice}: it goes out by itself, and the box is empty`, [box.sent[1]?.[1].content, chat.text(), box.uploads.get("1")?.length ?? 0], [choice === "Send anyway" ? "omw look" : "omw home look", "", 0]);
        // Without what marks a file that may go as it is. No request has that (phone_gate_test.mjs).
        const name = box.sent[1]?.[2].attachmentsToUpload[0].filename.replace(/[\u2061-\u2063]/g, "");
        ok(`${choice}: ${again ? "it runs, and the file has another name" : "the file goes out as it is"}`, box.sent.length === 2 && (name === "my name.png") === !again && p.status("AnonymiseFileNames").started === again, name);
        check("nothing failed", p.failed, []);
    }
}
done();
