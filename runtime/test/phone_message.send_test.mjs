// The hook on messages in Discord's React Native client (runtime/host/react-native/message.send.js).
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";

const OMW = { plugins: ["textReplace"], settings: { TextReplace: { stringRules: [{ id: "1", name: "", find: "omw", replace: "omw home", onlyIfIncludes: "" }], regexRules: [] } } };
const ACTIONS = "actions/MessageActionCreators.tsx", CHAT = "modules/chat_input/native/ChatInput.tsx";
const chatInput = [() => ({ chatInputHandleSendText() { } }), [ACTIONS]];
const plain = sent => () => ({ default: {
    sendMessage(...a) { sent.push(["send", ...a]); return this; }, editMessage(...a) { sent.push(["edit", ...a]); },
    _sendMessage(...a) { sent.push(["inner", ...a]); }, getSendMessageOptions() { },
} });

{   // Discord 359.0 as its bytecode has it: the first message to someone makes the channel and then calls
    // sendMessage again with the same message; a retry sends the stored text in a new object.
    const wire = [];
    const discord = {
        [ACTIONS]: () => {
            const actions = {
                async sendMessage(channel, message, wait = true, options = {}) {
                    if (channel === "placeholder") return actions.sendMessage("2", message, wait, options);
                    return actions._sendMessage(channel, message, options);
                },
                _sendMessage(channel, message, options) { wire.push([channel, message.content, options.location]); },
                editMessage(channel, id, message) { wire.push(["edit", message.content]); },
                getSendMessageOptions() { },
            };
            return { default: actions };
        },
        [CHAT]: chatInput,
    };
    const p = await startPhone({ ...OMW, discord });
    let asked = 0;
    p.C.http = (http => (...a) => { asked++; return http(...a); })(p.C.http);
    const actions = p.discord.r(ACTIONS).default, typed = { location: "chat_input" };
    await actions.sendMessage("1", { content: "omw" }, undefined, typed);
    await actions.sendMessage("placeholder", { content: "omw" }, undefined, typed);
    check("changed once, also in a new chat", wire.splice(0), [["1", "omw home", "chat_input"], ["2", "omw home", "chat_input"]]);
    check("asked once each", asked, 2);
    await actions.sendMessage("placeholder", { content: "hello" }, undefined, typed);
    check("one the plugins left alone isn't asked about twice either", asked, 3);
    wire.length = 0;
    await actions.sendMessage("1", { content: "omw home" }, undefined, { location: "explicit_retry" });
    await actions.sendMessage("1", { content: "https://tenor.com/omw" }, undefined, { location: "gif_reply" });
    check("retries and GIF links stay as they are", wire.splice(0).map(x => x[1]), ["omw home", "https://tenor.com/omw"]);
    for (const location of ["thread_creation", "a place of the future", undefined]) await actions.sendMessage("1", { content: "omw" }, undefined, { location });
    await actions.sendMessage("1", { content: "omw" });
    check("typed anywhere else", wire.splice(0).map(x => x[1]), Array(4).fill("omw home"));
    // Only sendMessage and editMessage change text; what other code hands to the inner one is not typed.
    actions._sendMessage("1", { content: "omw" }, {});
    check("the inner one is counted, not changed", [wire.splice(0)[0][1], p.reports.includes("inner")], ["omw", true]);
}
{   // ---- what goes in and what comes out ----
    const sent = [];
    const p = await startPhone({ plugins: ["textReplace", "unindent"], settings: OMW.settings, discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput } });
    const actions = p.discord.r(ACTIONS).default, options = { nonce: 1 };
    const original = { content: "omw soon", tts: false };
    ok("keeps this", actions.sendMessage("1", original, undefined, options, "more") === actions);
    const [, channel, message, wait, passed, more] = sent.pop();
    check("all arguments arrive", [channel, message, wait === undefined, passed === options, more], ["1", { content: "omw home soon", tts: false }, true, true, "more"]);
    check("Discord's own object is not changed", original.content, "omw soon");
    const same = { content: "hello" };
    actions.sendMessage("1", same);
    ok("nothing to change: the same object goes through", sent.pop()[2] === same);
    actions.sendMessage("1", { content: "" });
    actions.editMessage("1", "2", undefined, "more");
    check("no text", sent.splice(0).map(x => x.length), [5, 5]);
    actions.editMessage("1", "2", { content: "```\n  a\n```" }, "more");
    check("an edit goes to the plugins that change edits", sent.pop(), ["edit", "1", "2", { content: "```\na\n```", tts: false }, "more"]);
}
{   // ---- the rest of a message, by Discord's names ----
    const sent = [];
    const p = await startPhone({ discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput } });
    let body;
    p.C.http = (key, path, status, text) => { body = JSON.parse(text); return JSON.stringify({ ...body, flags: 4096, allowed_mentions: { parse: [], replied_user: false } }); };
    const options = { messageReference: { channel_id: "1", message_id: "2" }, stickerIds: ["3"], location: "chat_input" };
    p.discord.r(ACTIONS).default.sendMessage("1", { content: "hi" }, true, options);
    check("plugins see the reply and the stickers", body, { content: "hi", tts: false, message_reference: { channel_id: "1", message_id: "2" }, sticker_ids: ["3"] });
    check("and can change the flags and the mentions", sent.pop()[4], { ...options, allowedMentions: { parse: [], replied_user: false }, flags: 4096 });
    check("Discord's own options are not changed", Object.keys(options).length, 3);
}
{   // ---- whatever breaks in the bridge, the message goes out and Discord's modules load ----
    const sent = [], broken = () => { throw Error("bridge"); };
    const p = await startPhone({
        ...OMW, bridge: { state: broken, from: broken, post: broken, report: broken, failed: broken },
        discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput, ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({})])) },
    });
    const actions = p.discord.r(ACTIONS).default;
    actions.sendMessage("1", { content: "omw" });
    actions.editMessage("1", "2", { content: "omw" }, "extra");
    check("as it was typed", sent, [["send", "1", { content: "omw" }, null, null], ["edit", "1", "2", { content: "omw" }, "extra"]], v => JSON.stringify(v, (_, x) => x === undefined ? null : x));
}
{   // ---- something that only looks like the message module loads first; the message box doesn't use it ----
    const sent = [];
    const p = await startPhone({ ...OMW, discord: { "decoy.tsx": plain([]), "other.tsx": [() => ({ chatInputHandleSendText() { } }), ["x"]] } });
    check("not confirmed by a module the message box doesn't use", p.state("message.send"), "starting");
    p.discord = p.startDiscord({ "decoy.tsx": plain([]), [ACTIONS]: plain(sent), [CHAT]: chatInput });
    check("confirmed by the real one", p.state("message.send"), "yes");
    p.discord.r(ACTIONS).default.sendMessage("1", { content: "omw" });
    check("and that one is changed", sent.pop()[2].content, "omw home");
}
{   // ---- Cinder gives no answer: held back only while a plugin protects something in messages ----
    const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
    const sent = [], toasts = [];
    const p = await startPhone({ plugins: ["anonymiseFileNames", ...OMW.plugins], settings: OMW.settings, discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput, [TOAST]: () => ({ showToast(t) { toasts.push(t.text); } }) } });
    const actions = p.discord.r(ACTIONS).default, from = p.host.from;
    const file = () => ({ attachmentsToUpload: [{ filename: "my name.png" }] });
    p.host.from = () => undefined;
    actions.sendMessage("1", { content: "omw" }, undefined, file());
    await p.settle();
    check("held back, and the user is told", [sent.length, toasts.length, p.reports.includes("held-message")], [0, 1, true]);
    p.host.from = from;
    const options = file();
    await actions.sendMessage("1", { content: "omw" }, undefined, options);
    ok("it answers again", sent.length === 1 && sent[0][2].content === "omw home" && options.attachmentsToUpload[0].filename !== "my name.png");
    p.setPlugin("AnonymiseFileNames", false);
    await p.settle();
    p.host.from = () => undefined;
    await actions.sendMessage("1", { content: "omw" }, undefined, file());
    check("nothing to protect: sent as typed", [sent.length, sent[1][2].content, toasts.length], [2, "omw", 1]);
}
{   // ---- a fault of Cinder's own: the saved settings decide, whatever the runtime said ----
    const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
    const NOTE = "Not sent: AnonymiseFileNames protects file names, but Cinder didn't answer. You can switch it off in Cinder's settings.";
    const begin = async (options = {}) => {
        const sent = [], toasts = [];
        const p = await startPhone({ plugins: ["anonymiseFileNames", ...OMW.plugins], settings: OMW.settings, ...options, discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput, [TOAST]: () => ({ showToast(t) { toasts.push(t.text); } }) } });
        const send = async (text = "omw", files = [{ filename: "a.png" }]) => { const n = sent.length; p.discord.r(ACTIONS).default.sendMessage("1", { content: text }, undefined, files && { attachmentsToUpload: files }); await p.settle(); return sent.length > n ? sent.at(-1)[2].content : "held"; };
        return { p, sent, toasts, send };
    };
    const faults = {
        "no answer": p => { p.host.from = () => undefined; },
        "an exception": p => { p.host.from = () => { throw Error("broken"); }; },
        "nonsense": p => { p.host.from = () => "{not json"; },
    };
    for (const [what, fault] of Object.entries(faults)) {
        const { p, toasts, send, sent: all } = await begin();
        fault(p);
        check(`${what}: held, and the user is told what to do`, [await send(), toasts], ["held", [NOTE]]);
        p.saved.set("Cinder.changeMessages", "false");
        check(`${what}: message changes are off, the same message goes out`, [await send(), toasts.length], ["omw", 1]);
        p.saved.delete("Cinder.changeMessages");
        check(`${what}: on again`, await send(), "held");
        p.setPlugin("AnonymiseFileNames", false);
        check(`${what}: the plugin is off, the same message goes out`, [await send(), toasts.length], ["omw", 2]);
        check(`${what}: each is counted`, p.reports.filter(r => r === "held-message" || r === "unanswered"), ["held-message", "unanswered", "held-message", "unanswered"]);
        p.setPlugin("AnonymiseFileNames", true);
        check(`${what}: and on: held, although the runtime can't say so`, await send(), "held");
        check(`${what}: a text without files is never held`, [await send("hello", null), toasts.length], ["hello", 3]);
        const edited = all.length;
        p.discord.r(ACTIONS).default.editMessage("1", "2", { content: "better" });
        check(`${what}: nor is an edit`, all.length, edited + 1);
    }
    // The runtime isn't there yet, or never comes.
    const silent = { from: () => undefined, post() { }, receive() { } };
    const early = await begin({ bridge: silent });
    check("right after the start of the app: held", [await early.send(), early.toasts], ["held", [NOTE]]);
    early.p.setPlugin("AnonymiseFileNames", false);
    check("and out once the plugin is off", await early.send(), "omw");
    const free = await begin({ plugins: OMW.plugins, bridge: silent });
    check("nothing protects anything: Discord isn't kept from sending", [await free.send(), free.toasts], ["omw", []]);
    // One that can't run here protects nothing, but the user has it on.
    const lacks = await begin({ bridge: silent, without: ["http.request"] });
    check("a plugin that lacks something here: held, unless there is no file", [await lacks.send(), await lacks.send("hello", null)], ["held", "hello"]);

    // Two that wait: each has its own time.
    const { p, sent, toasts } = await begin({ plugins: ["anonymiseFileNames"] });
    const { addMessagePreSendListener } = p.shim("@api/MessageEvents"), actions = p.discord.r(ACTIONS).default;
    addMessagePreSendListener(() => new Promise(() => { }));
    const file = () => ({ attachmentsToUpload: [{ filename: "a.png" }] });
    actions.sendMessage("1", { content: "one" }, undefined, file());
    p.discord.fire(4999);
    actions.sendMessage("1", { content: "two" }, undefined, file());
    await p.settle();
    check("both wait", [sent.length, toasts.length], [0, 0]);
    p.discord.fire(5000);
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
    check("each is held, and the user is told", [sent.length, toasts.length], [0, 2]);
}
{   // ---- message.cancel is there whenever message.send is ----
    const p = await startPhone({ client: ["message.send"] }), both = () => ["message.send", "message.cancel"].map(p.state);
    const before = both();
    p.client.state("message.send", "yes");
    const there = both(), says = p.shim("cinder/host").hostHas("message.cancel");
    p.client.state("message.send", "missing");
    check("with it, and gone with it", [before, there, says, both()], [["starting", "starting"], ["yes", "yes"], true, ["missing", "missing"]]);
    const none = await startPhone({ client: ["toast"] });
    check("a client without either", none.state("message.cancel"), "no");
}
{   // ---- a client learns from the start whether a plugin protects something in messages ----
    const told = p => p.sent.filter(([f, name]) => f === "message.send" && name === "guarded").map(a => a[2]);
    const p = await startPhone({ plugins: ["textReplace"], client: ["message.send"] });
    p.client.state("message.send", "yes");
    await p.settle();
    check("also when none does", told(p), [false]);
    p.client = p.startClient(["message.send"]);
    p.client.state("message.send", "yes");
    await p.settle();
    check("and the next one again", told(p), [false, false]);
    const q = await startPhone({ plugins: ["anonymiseFileNames", "silentTyping"], client: ["message.send", "http.request", "http.block"] });
    for (const f of ["message.send", "http.request", "http.block"]) q.client.state(f, "yes");
    await q.settle();
    check("AnonymiseFileNames does", told(q).at(-1), true);
}
{   // ---- a plugin cancels, or works on its answer (the runtime's own code, no stand-in) ----
    const sent = [];
    const p = await startPhone({ ...OMW, discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput } });
    const actions = p.discord.r(ACTIONS).default, events = p.shim("@api/MessageEvents");
    const texts = () => sent.splice(0).map(x => x[x[0] === "edit" ? 3 : 2].content);
    let answer, asked = 0;
    events.addMessagePreSendListener((_, m) => answer(m));
    events.addMessagePreSendListener(() => { asked++; });

    answer = () => ({ cancel: true });
    actions.sendMessage("1", { content: "no" });
    await p.settle(); p.tick(10000); p.discord.fire(60000); await p.settle();
    check("cancelled: nothing is sent, now or later", [sent.length, p.outcomes.at(-1)], [0, "cancelled"]);
    check("the listeners after it aren't asked", asked, 0);

    // Two messages, and the first is the slow one.
    const waiting = [];
    answer = m => new Promise(done => waiting.push(() => { m.content += "!"; done(); }));
    actions.sendMessage("1", { content: "omw first" });
    actions.sendMessage("1", { content: "second" });
    await p.settle();
    check("nothing is sent while a plugin works", sent.length, 0);
    waiting[1]?.(); await p.settle();
    check("the second doesn't overtake the first", sent.length, 0);
    waiting[0](); await p.settle(); waiting[1]?.(); await p.settle();
    check("both, in order, changed once", texts(), ["omw home first!", "second!"]);

    answer = () => new Promise(done => waiting.push(() => done({ cancel: true })));
    waiting.length = 0;
    actions.sendMessage("1", { content: "later no" });
    await p.settle(); waiting[0](); await p.settle(); p.tick(10000); p.discord.fire(60000); await p.settle();
    check("cancelled later: nothing is sent", sent.length, 0);

    waiting.length = 0;
    actions.sendMessage("1", { content: "too slow" });
    await p.settle(); p.tick(4600); await p.settle();
    check("the runtime's time is up: the original, once", texts(), ["too slow"]);
    waiting[0](); await p.settle(); p.discord.fire(60000); await p.settle();
    check("what comes after that counts for nothing", sent.length, 0);

    answer = () => { throw Error("the plugin broke"); };
    actions.sendMessage("1", { content: "omw" });
    await p.settle();
    check("a plugin that breaks is left out, the others count", texts(), ["omw home"]);
}
{   // ---- Translate answers later for every message ----
    const sent = [];
    const p = await startPhone({ plugins: ["textReplace", "translate"], settings: OMW.settings, system: { fetch: { start: () => true } },
        discord: { [ACTIONS]: plain(sent), [CHAT]: chatInput } });
    check("it runs, or says what is missing", typeof p.status("Translate").started, "boolean");
    const actions = p.discord.r(ACTIONS).default;
    for (const content of ["omw", "two", "three"]) actions.sendMessage("1", { content });
    await p.settle();
    check("every message goes out, in order, without waiting for a timer", sent.map(x => x[2].content), ["omw home", "two", "three"]);
}
{   // ---- a client learns from the start whether a plugin protects something in messages ----
    const told = p => p.sent.filter(([f, name]) => f === "message.send" && name === "guarded").map(a => a[2]);
    const p = await startPhone({ plugins: ["textReplace"], client: ["message.send"] });
    p.client.state("message.send", "yes");
    await p.settle();
    check("also when none does", told(p), [false]);
    const q = await startPhone({ plugins: ["anonymiseFileNames", "silentTyping"], client: ["message.send", "http.request", "http.block"] });
    for (const f of ["message.send", "http.request", "http.block"]) q.client.state(f, "yes");
    await q.settle();
    check("AnonymiseFileNames does", told(q).at(-1), true);
    check("and a host knows before the plugin has started", q.info.plugins.map(x => [x.name, !!x.protects?.includes("file names")]), [["AnonymiseFileNames", true], ["SilentTyping", false]]);
}
{   // ---- an answer that is none never means "nothing changed": only "" does ----
    const p = await startPhone({ plugins: ["textReplace"], client: ["message.send"] });
    p.client.state("message.send", "yes");
    await p.settle();
    const ask = () => { try { return p.client.from("message.send", "message", { kind: "send", channelId: "1", body: { content: "hi", tts: false } }); } catch { return "no answer"; } };
    const http = p.C.http, answers = odd => { p.C.http = () => odd; const out = ask(); p.C.http = http; return out; };
    check("unchanged", answers(""), {});
    check("nothing, or what isn't JSON", [undefined, null, 7, "{", "null"].map(answers), Array(5).fill("no answer"));
    check("one that comes later", answers('{"pending":9}'), { pending: 9 });
    p.sent.length = 0;
    __native.httpDone(9, undefined);
    await p.settle();
    check("and is none: the client hears that at once", p.sent.filter(x => x[1] === "answer").map(x => x[2]), [9]);
    check("as null", p.sent.filter(x => x[1] === "answer").map(x => x[3]), [null]);
}
done();
