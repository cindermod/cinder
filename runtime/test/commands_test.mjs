// Node test: @api/Commands' option parsing. Subcommands ("/tags delete greet") come as Discord
// sends them, and commands without subcommands parse as before. ATTACHMENT options: overlapping
// runs in one channel keep their own files, a command removed while its dialog is open does not run.
// Run: node runtime/test/commands_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const posts = [], toasts = [];     // what was sent to a channel for everybody; what the user was told
let onUpload;   // happens while a file is on its way
const dialogs = [];   // open dialogs' ids, answered with answer()
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, openFile: id => { dialogs.push(id); },
    toast(text) { toasts.push(text); return true; },
    rest(id, method, url, body) {
        if (method === "POST") posts.push([url, JSON.parse(body).content]);
        const answer = /attachments$/.test(url) ? { attachments: [{ id: "0", upload_url: "https://storage.example/x", upload_filename: "x/petpet.gif" }] } : {};
        setImmediate(() => { if (answer.attachments) onUpload?.(); globalThis.__cinderRestDone(id, "200", JSON.stringify(answer), ""); });
        return true;
    },
    fetch(id) { setImmediate(() => globalThis.__cinderFetchDone(id, "200", "", "[]", new ArrayBuffer(0))); return true; } },
    { allowErrors: /executing command "hold" string$/ });
const [{ parseArgs, registerCommand, sendBotMessage, unregisterCommand }, { UploadAttachmentStore, UploadManager, FluxDispatcher }] = await bundle(["@api/Commands", "@webpack/common"]);

const T = { SUB: 1, STRING: 3, BOOLEAN: 5 };
const cmd = { name: "x", options: [{ name: "a", type: T.SUB }, { name: "b", type: T.SUB, options: [{ name: "n", type: T.STRING, required: true }] }] };
check("subcommand without options", parseArgs(cmd, "a"), [{ name: "a", type: T.SUB, options: [], focused: undefined }]);
check("subcommand with a lone string option takes the rest", parseArgs(cmd, "b  two words"), [{ name: "b", type: T.SUB, options: [{ name: "n", type: T.STRING, value: "two words", focused: undefined }], focused: undefined }]);
const err = text => { try { parseArgs(cmd, text); return "no error"; } catch (e) { return String(e); } };
check("unknown subcommand", err("c"), 'unknown subcommand "c", use one of: a, b');
check("no subcommand", err(""), "use one of: a, b");
check("subcommand's required option", err("b"), "n is required");
check("commands without subcommands parse as before", parseArgs({ options: [{ name: "m", type: T.STRING }] }, " hi there "), [{ name: "m", type: T.STRING, value: "hi there", focused: undefined }]);

const plain = { options: [{ name: "user", type: 6, required: true }, { name: "count", type: 4 }, { name: "loud", type: T.BOOLEAN }] };
check("commands without subcommands: name:value options as before", parseArgs(plain, 'loud:yes user:<@123456789012345678> count:3'),
    [{ name: "user", type: 6, value: "123456789012345678", focused: undefined }, { name: "count", type: 4, value: 3, focused: undefined }, { name: "loud", type: T.BOOLEAN, value: true, focused: undefined }]);

// ATTACHMENT options: named on their own ("image", "image:", or with any value), they come with no
// value; runCommand asks for the file with the Open dialog before execute() (petpet_test.mjs).
const att = { options: [{ name: "image", type: 11 }, { name: "url", type: T.STRING }, { name: "n", type: 4 }] };
const A = [{ name: "image", type: 11, value: undefined, focused: undefined }];
check("attachment named on its own", parseArgs(att, "image"), A);
check("attachment as image:", parseArgs(att, "n:3 image:"), [...A, { name: "n", type: 4, value: 3, focused: undefined }]);
check("attachment with a value", parseArgs(att, "image:x"), A);
check("attachment not named", parseArgs(att, 'url:"an image" n:2'), [{ name: "url", type: T.STRING, value: "an image", focused: undefined }, { name: "n", type: 4, value: 2, focused: undefined }]);
check("a bare word only names attachment options", parseArgs(att, "url n"), []);

// ---- ATTACHMENT runs ----------------------------------------------------------------------------
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const answer = name => globalThis.__cinderFileDone(dialogs.shift(), name, "", new Uint8Array([1, 2]).buffer);
const bot = [];
FluxDispatcher.subscribe("MESSAGE_CREATE", a => { if (a.message?.flags & 64) bot.push(a.message.content); });
const files = () => UploadAttachmentStore.getUploads("10", 5).map(u => u.filename);
const gates = [], read = [];
registerCommand({
    name: "slow", description: "x", options: [{ name: "file", type: 11 }],
    // Reads its file only after an await, as an async plugin may; "clear" clears the channel's
    // files first, as petpet does (Vencord's UploadManager.clearAll).
    async execute(args, ctx) {
        const up = UploadAttachmentStore.getUpload(ctx.channel.id, "file", 5);
        if (args.some(a => a.name === "file") && gates.length === 0) UploadManager.clearAll(ctx.channel.id, 5);
        await new Promise(r => gates.push(r));
        read.push(up?.filename ?? null);
    },
});
C.runCommand("/slow file", "10");
await settle();
answer("first.png");
await settle();
check("run 1 has its file and waits", [files(), gates.length], [[], 1]);
C.runCommand("/slow file", "10");
await settle();
answer("second.png");
await settle();
check("run 2 picks its own file while run 1 waits", [files(), gates.length], [["second.png"], 2]);
gates.shift()();
await settle();
check("run 1 done: run 2's file is kept (only a run's own files are removed)", [read, files()], [["first.png"], ["second.png"]]);
gates.shift()();
await settle();
check("run 2 read its own file, then it is removed", [read, files()], [["first.png", "second.png"], []]);

// Without the plugin's clearAll, a second run's file would replace the first's: refused instead.
registerCommand({ name: "hold", description: "x", options: [{ name: "file", type: 11 }], async execute(args, ctx) {
    await new Promise(r => gates.push(r));
    read.push(UploadAttachmentStore.getUpload(ctx.channel.id, "file", 5)?.filename ?? null);
} });
read.length = 0;
C.runCommand("/hold file", "10");
await settle();
answer("a.png");
await settle();
C.runCommand("/hold file", "10");
await settle();
answer("b.png");
await settle();
check("a second run while the first still holds its file: refused, the first keeps its file",
    [bot.length === 1 && /still using its file file/.test(bot[0]), files()], [true, ["a.png"]]);
gates.shift()();
await settle();
check("the first run read its own file", [read, files()], [["a.png"], []]);

// The command is removed (its plugin turned off) while its dialog is open: execute() does not run.
let ran = 0;
registerCommand({ name: "gone", description: "x", options: [{ name: "file", type: 11 }], execute() { ran++; } });
C.runCommand("/gone file", "10");
await settle();
unregisterCommand("gone");
answer("x.png");
await settle();
check("removed during the dialog: not run, its file removed", [ran, files()], [0, []]);
registerCommand({ name: "gone", description: "x", options: [{ name: "file", type: 11 }], execute() { ran++; } });
C.runCommand("/gone file", "10");
await settle();
answer("x.png");
await settle();
check("still registered: runs", ran, 1);
C.runCommand("/gone file", "10");
await settle();
globalThis.__cinderFileDone(dialogs.shift(), "", "", undefined);
await settle();
check("dialog cancelled: the command does not run", [ran, files()], [1, []]);

// ---- a command that is over late: its plugin is off by then, or another account is there ----
{
    let end, fail;
    const late = { name: "late", description: "x", inputType: 1, execute: () => new Promise((resolve, reject) => { end = resolve; fail = reject; }) };
    const run = async (between, finish) => {
        registerCommand(late); bot.length = posts.length = 0;
        C.runCommand("/late", "10"); await settle();
        await between?.(); finish(); await settle();
        unregisterCommand("late");
        return [posts.splice(0), bot.length];
    };
    const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [], private_channels: [] } }));
    ready("1");
    const text = () => end({ content: "for everybody" });
    check("its text is sent", await run(null, text), [[["/channels/10/messages", "for everybody"]], 0]);
    check("one that is marked as only for the user isn't", await run(null, () => end({ content: "private", flags: 64 })), [[], 0]);
    for (const [what, more] of [["as it is", {}], ["with flags of its own", { flags: 4 }], ["with no flags", { flags: 0 }], ["with nonsense", { flags: "none" }]])
        check(`nor what sendBotMessage gave back, ${what}`, await run(null, () => end(sendBotMessage("10", { content: "private", ...more }))), [[], 1]);
    const changed = sendBotMessage("10", { content: "private" }); changed.flags = 0;
    check("nor when the plugin takes the mark away", await run(null, () => end(changed)), [[], 0]);
    check("nor a copy", await run(null, () => end({ ...sendBotMessage("10", { content: "private", flags: 4 }) })), [[], 1]);
    check("switched off meanwhile: nothing is sent", await run(() => unregisterCommand("late"), text), [[], 0]);
    check("off and on again: still nothing", await run(() => { unregisterCommand("late"); registerCommand({ ...late }); }, text), [[], 0]);
    check("nor does it say that it failed", await run(() => unregisterCommand("late"), () => fail(new Error("stopped"))), [[], 0]);
    check("another account: nothing is sent from it", await run(() => ready("2"), text), [[], 0]);

    // What the plugin sends itself, after an await: a message, a change, a file (/petpet makes its picture first).
    const [{ sendMessage }, { sendFiles }, { RestAPI }] = await bundle(["@utils/discord", "@api/Upload", "@webpack/common"]);
    ready("2");   // these modules come with stores of their own, which haven't heard yet who is signed in
    let go, out;
    const own = { name: "own", description: "x", inputType: 0, execute: () => new Promise(r => { go = r; }).then(f => f()).then(() => { out = "sent"; }, e => { out = e.name; }) };
    const late2 = async (send, between, times = 1) => {
        C.runAs("Own", registerCommand, undefined, own);   // a plugin's: whose code runs is followed over each await
        posts.length = toasts.length = 0; out = undefined;
        C.runCommand("/own", "10"); await settle();
        await between?.(); go(send); await settle();
        unregisterCommand("own");
        return [out, posts.length, toasts.length];
    };
    let account = 2;
    const other = () => ready(String(++account));
    for (const [what, send] of Object.entries({ "a message": () => sendMessage("10", { content: "hi" }), "a request of its own": () => RestAPI.post({ url: "/channels/10/messages", body: { content: "hi" } }) })) {
        check(`${what}, later: goes`, await late2(send), ["sent", 1, 0]);
        check(`${what}, later, from another account: doesn't, and the user is told`, await late2(send, other), ["AccountSwitched", 0, 1]);
    }
    check("the words of that", toasts, ["/own wasn't sent, because you switched the account"]);
    check("one that tries again and again: told once", await late2(async () => { for (let i = 0; i < 5; i++) await sendMessage("10", { content: "hi" }).catch(() => { }); return sendMessage("10", { content: "hi" }); }, other), ["AccountSwitched", 0, 1]);
    check("a file: not even uploaded", await late2(() => sendFiles("10", [{ name: "petpet.gif", data: "GIF" }]), other), ["AccountSwitched", 0, 1]);
    check("reading does no harm", (await late2(() => RestAPI.get({ url: "/channels/10" }), other))[0], "sent");
    // The account is switched while the file is on its way.
    onUpload = other;
    check("switched during the upload: the message with it isn't sent", [await late2(() => sendFiles("10", [{ name: "petpet.gif", data: "GIF" }])), posts.map(p => p[0])], [["AccountSwitched", 1, 1], ["/channels/10/attachments"]]);
    onUpload = undefined;
    posts.length = 0;
    await sendMessage("10", { content: "by itself" });
    check("what no command started goes from the account that is there", posts.length, 1);
}

done();
