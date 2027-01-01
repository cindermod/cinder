// Node test: @api/Commands' option parsing. Subcommands ("/tags delete greet") come as Discord
// sends them, and commands without subcommands parse as before. ATTACHMENT options: overlapping
// runs in one channel keep their own files, a command removed while its dialog is open does not run.
// Run: node runtime/test/commands_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const dialogs = [];   // open dialogs' ids, answered with answer()
let names = null;   // what the core was told (__native.commandNames)
let held = false;
const refused = [];   // toasts
const C = bootCinder({ changesHeld: () => held, toast: t => { refused.push(t); return true; }, now: () => 1000, commandNames: t => { names = JSON.parse(t); }, pluginEnabled: () => true, openFile: id => { dialogs.push(id); } },
    { allowErrors: /executing command "hold" \(a text\)$/ });
const [{ parseArgs, registerCommand, unregisterCommand }, { UploadAttachmentStore, UploadManager, FluxDispatcher }] = await bundle(["@api/Commands", "@webpack/common"]);

const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "me" }, guilds: [] } }));
login("1");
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

// SilentTyping toggles when its only option is omitted. Bad input must not count as
// omission, or as false, since either can turn off hiding your typing.
const toggle = { options: [{ name: "value", type: T.BOOLEAN }] };
check("no argument still toggles", parseArgs(toggle, "   "), []);
for (const [value, words] of [[true, ["true", "YES", "1", "on"]], [false, ["false", "No", "0", "OFF"]]]) {
    for (const word of words)
        check("boolean " + word, parseArgs(toggle, " value:" + word + " "), [{ name: "value", type: T.BOOLEAN, value, focused: undefined }]);
}
check("quoted boolean", parseArgs(toggle, 'value:"false"')[0].value, false);
const rejected = (cmd, input) => {
    try { parseArgs(cmd, input); return false; }
    catch (e) { return String(e).includes("true") && String(e).includes("false"); }
};
for (const input of ["value:treu", "true", "value:", 'value:""', "hidden:true", "value:true extra", "value:true value:false", "x-value:false"])
    check("reject " + input, rejected(toggle, input), true);
check("invalid boolean beside another option", rejected(plain, "user:123456789012345678 loud:maybe"), true);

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
FluxDispatcher.subscribe("MESSAGE_CREATE", a => { if (a.message?.flags === 64) bot.push(a.message.content); });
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

// Switching to another login must not hand over the file or the text.
C.runCommand("/gone file", "10");
await settle();
login("2");
answer("previous.png");
await settle();
check("a previous login cannot add an upload", [ran, files()], [1, []]);
C.runCommand("/gone file", "10");
await settle();
held = true; C.accountsChanged();
held = false; C.accountsChanged();
answer("mixed.png");
await settle();
check("two accounts during the picker invalidate its reply", [ran, files()], [1, []]);
C.runCommand("/gone file", "10");
login("3");
await settle();
check("a switch before the first callback opens no dialog", dialogs, []);
registerCommand({ name: "pair", description: "x", options: [{ name: "one", type: 11 }, { name: "two", type: 11 }], execute() { ran++; } });
C.runCommand("/pair one two", "10");
await settle();
answer("one.png");
await settle();
check("a partial selection stays outside the shared store", [dialogs.length, files()], [1, []]);
C.http("req:POST /auth/logout", "/auth/logout", 0, "");
answer("two.png");
await settle();
check("logout during the second picker cancels the entire command", [ran, files()], [1, []]);
login("3");
const before = bot.length;
registerCommand({ name: "delayed", description: "x", execute() { return new Promise((_, reject) => gates.push(reject)); } });
C.runCommand("/delayed", "10");
await settle();
login("4");
gates.shift()(new Error("previous account"));
await settle();
check("a late failure stays out of the next chat", bot.length, before);
held = true;
check("ambiguous command is consumed, never posted as text", C.runCommand("/gone file", "10"), true);
await settle();
check("no dialog or invocation until sign-in is confirmed", [dialogs, ran], [[], 1]);
held = false;

read.length = 0;
C.runCommand("/hold file", "10");
await settle();
answer("previous.png");
await settle();
login("5");
C.runCommand("/gone file", "10");
await settle();
check("a paused reader prevents a new login from refilling the store", [dialogs, files()], [[], []]);
gates.shift()();
await settle();
check("the old reader sees no file", read, [null]);
C.runCommand("/gone file", "10");
await settle();
answer("current.png");
await settle();
check("the new login can pick a file when the previous reader returns", [ran, files()], [2, []]);

C.runCommand("/hold", "10");
await settle();
login("6");
C.runCommand("/gone file", "10");
await settle();
check("an optional file reader also protects the shared store", [dialogs, files()], [[], []]);
gates.shift()();
await settle();
check("no file from the new account reaches an optional reader", read, [null, null]);

// One that never returns: after a switch the others wait for it, until its command is taken away (its plugin was turned off).
const hang = () => registerCommand({ name: "hang", description: "x", options: [{ name: "file", type: 11 }], execute: () => new Promise(() => { }) });
const fileRuns = async (then = () => { }) => {
    const had = ran;
    C.runCommand("/gone file", "11");
    await settle();
    then();
    if (dialogs.length) answer("current.png");
    await settle();
    return ran - had;
};
hang();
C.runCommand("/hang file", "10");
await settle();
answer("a.png");
await settle();
check("a command that never ends: others with a file still run", await fileRuns(), 1);
login("7");
refused.length = 0;
check("a new sign-in waits for it, and is told which one", [await fileRuns(), refused.length, /Wait for \/hang to finish/.test(refused[0])], [0, 1, true]);
unregisterCommand("hang");
hang();
check("but not once its command was taken away", [await fileRuns(), refused.length], [1, 1]);
C.runCommand("/hang file", "10");
await settle();
answer("a.png");
await settle();
check("its new run doesn't hold up this sign-in either", await fileRuns(), 1);
login("8");
check("and the next one waits for that run", await fileRuns(), 0);
unregisterCommand("hang");
check("until it is gone too", await fileRuns(), 1);

// The core keeps the names, so that a command isn't posted as a message when JavaScript can't run it.
check("the core knows every command", names, [...C.commands.keys()]);
registerCommand({ name: "told", description: "x", execute() { } });
check("also a new one", names.includes("told"), true);
unregisterCommand("told");
check("and no longer once it is gone", [names.includes("told"), names.length], [false, C.commands.size]);
for (const p of C.pluginHooks) p.start?.({ name: "Told", commands: [{ name: "by plugin", description: "x", execute() { } }] });
check("a plugin's, when it starts", names.includes("by plugin"), true);
for (const p of C.pluginHooks) p.stop?.({ name: "Told", commands: [{ name: "by plugin" }] });
check("and stops", names.includes("by plugin"), false);

done();
