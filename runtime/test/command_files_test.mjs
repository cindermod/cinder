// Node test: a file picked for a command is only for the run it was picked for (@api/Commands, cinder/stores, js/cinder.js
// "run"). An older run may still be at work when somebody else has signed in and picks a file: it finds nothing, in no channel
// and on no way. A run finds its own file as before, also after an await of a built-in plugin. Code of which nobody can say
// whose it is (after a native await, a listener) finds one only as long as one account has signed in since the start.
// A command that is cut off, and JavaScript inside JavaScript, through the real core: js_turn_test.cpp.
// Run: node runtime/test/command_files_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const dialogs = [];
let clock = 1000, turn = 1, held = false, only = true;
const C = bootCinder({ changesHeld: () => held, onlyAccount: () => only, jsTurn: () => turn, now: () => clock, pluginEnabled: () => true, openFile: id => { dialogs.push(id); } });
// A plugin's source, compiled as Cinder's build does it: await becomes .then.
const compiled = { ts: `export async function readLater(gate: Promise<unknown>, read: () => void) { await gate; await null; read(); }` };
const [{ registerCommand, unregisterCommand }, { UploadAttachmentStore, UploadManager }, { readLater }] =
    await bundle(["@api/Commands", "@webpack/common", compiled]);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const login = async id => { C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "me" }, guilds: [] } })); await settle(); };
const start = async (text, channel, file) => {
    const before = dialogs.length;
    C.runCommand(text, channel);
    await settle();
    if (dialogs.length > before) globalThis.__cinderFileDone(dialogs.pop(), file, "", new Uint8Array([1, 2]).buffer);
    await settle();
};
const FILE = [{ name: "file", type: 11 }];
const names = channel => [
    UploadAttachmentStore.getUploads(channel, 5).map(u => u.filename), UploadAttachmentStore.getUpload(channel, "file", 5)?.filename ?? null,
    UploadAttachmentStore.getFirstUpload(channel, 5)?.filename ?? null, UploadAttachmentStore.getUploadCount(channel, 5)];
const NOTHING = [[], null, null, 0], own = file => [[file], file, file, 1];

// How code goes on after it waited for `gate`: ways that stay the run's, and ways where nobody can say whose it is.
const ways = {
    "then": (gate, read) => gate.then(read),
    "a built-in plugin's await": (gate, read) => readLater(gate, read),
    "a timer": (gate, read) => gate.then(() => new Promise(r => setTimeout(() => { read(); r(); }, 10))),
    "a repeated timer": (gate, read) => new Promise(r => { const t = setInterval(() => { if (!gate.open) return; clearInterval(t); read(); r(); }, 10); }),
    "a microtask": (gate, read) => gate.then(() => new Promise(r => queueMicrotask(() => { read(); r(); }))),
    "catch and finally": (gate, read) => gate.then(() => { throw 1; }).catch(() => { }).finally(read),
};
const unknown = {
    "a native await": async (gate, read) => { await gate; read(); },
    "a store's listener": (gate, read) => { UploadAttachmentStore.addChangeListener(read); return gate.then(() => { UploadAttachmentStore.emitChange(); UploadAttachmentStore.removeChangeListener(read); }); },
    "a callback that Cinder keeps": (gate, read) => { const kept = C.claim(() => read()); return gate.then(() => C.callOwned(kept)); },
};
const newGate = () => { let open; const gate = new Promise(r => { open = r; }); gate.open = false; return { gate, go() { gate.open = true; open(); } }; };
const pass = async () => { for (let i = 0; i < 3; i++) { await settle(); clock += 20; C.tick(); } await settle(); };

let channel = 100, account = 10;
// One account since the start: code of an own plugin works as before.
const reads = {};
await login(String(++account));
for (const [way, wait] of Object.entries(unknown)) {
    const c = String(++channel), { gate, go } = newGate(), got = {};
    const ask = () => { got.now = names(c); held = true; got.held = names(c); held = false; only = false; got.unsure = names(c); only = true; };
    registerCommand({ name: "one", description: "x", options: FILE, execute: () => wait(gate, ask) });
    await start("/one file", c, "own.png");
    go();
    await pass();
    reads[way] = got;
    unregisterCommand("one");
}
for (const way in unknown) check(`only one account since the start, ${way}: the file, but none while that isn't certain`, reads[way], { now: own("own.png"), held: NOTHING, unsure: NOTHING });

for (const [way, wait] of Object.entries({ ...ways, ...unknown })) {
    // Not the first account since the start: its own file while the run goes on. (Even if the core said that it was the only one.)
    await login(String(++account));
    {
        const c = String(++channel), { gate, go } = newGate();
        let at, got = "never read";
        registerCommand({ name: "one", description: "x", options: FILE, execute() { at = names(c); return wait(gate, () => { got = names(c); }); } });
        await start("/one file", c, "own.png");
        go();
        await pass();
        check(`a later account, ${way}: ${way in ways ? "its own file" : "nothing, as nobody knows whose code it is"}`, [at, got], [own("own.png"), way in ways ? own("own.png") : NOTHING]);
        check("... and it is removed afterwards", C.stagedUploads(c, 5), []);
        unregisterCommand("one");
    }
    // Two accounts: every kind of old run, in its own channel and in the other one's. (An old run with a file option that is
    // still running holds the new one back: commands_test.mjs.)
    for (const [kind, options, awaited] of [["a file option, returned at once", FILE, false], ["no file option, returned at once", [], false], ["no file option, still running", [], true]])
        for (const other of [false, true]) {
            const c = String(++channel), next = other ? String(++channel) : c, { gate, go } = newGate(), seen = [];
            let hold, mine;
            registerCommand({ name: "old", description: "x", options, execute() { const work = wait(gate, () => { seen.push(...[c, next].map(names)); UploadManager.clearAll(next, 5); UploadManager.remove(next, "file", 5); }); if (awaited) return work; } });
            registerCommand({ name: "fresh", description: "x", options: FILE, execute: () => new Promise(r => { hold = r; }).then(() => { mine = names(next); }) });
            await start(options.length ? "/old file" : "/old", c, "old.png");
            await login(String(++account));
            await start("/fresh file", next, "new.png");
            const staged = C.stagedUploads(next, 5).length;
            go();
            await pass();
            hold?.();
            await settle();
            check(`another account, ${way}, ${kind}${other ? ", another channel" : ""}: it finds no file and takes none away`,
                [staged, seen.length > 0, seen.every(s => JSON.stringify(s) === JSON.stringify(NOTHING)), mine], [1, true, true, own("new.png")]);
            unregisterCommand("old");
            unregisterCommand("fresh");
        }
}

// The same account, two runs at once: each has its own.
{
    const reads = {}, gates = [];
    registerCommand({ name: "each", description: "x", options: FILE, execute: (_, ctx) => new Promise(r => gates.push(r)).then(() => { reads[ctx.channel.id] = [names("7"), names("8")]; }) });
    await start("/each file", "7", "seven.png");
    await start("/each file", "8", "eight.png");
    for (const go of gates) go();
    await settle();
    check("one account, two runs: each finds only its own file", reads, { 7: [own("seven.png"), NOTHING], 8: [NOTHING, own("eight.png")] });
    unregisterCommand("each");
}
// What the new run sets off in the old one's code: the old one's promise, a click's handler, and a wait inside a request.
{
    const seen = [];
    let wake;
    const handler = () => seen.push(names("9"));
    registerCommand({ name: "old", description: "x", execute() { new Promise(r => { wake = r; }).then(handler); } });
    registerCommand({ name: "fresh", description: "x", options: FILE, execute() { wake(); C.runAs(null, handler); C.flux("MESSAGE_CREATE", "{}"); handler(); return new Promise(r => setTimeout(r, 10)); } });
    await start("/old", "9");
    await login("99");
    await start("/fresh file", "9", "new.png");
    await pass();
    check("called from the new run: only what it calls itself finds the file", seen, [NOTHING, own("new.png"), NOTHING]);
}
// Left behind by code that was cut off, a run isn't the next code's.
{
    const seen = [];
    registerCommand({ name: "cut", description: "x", options: FILE, execute() {
        seen.push(names("12"));
        turn++;
        seen.push(names("12"), C.currentRun());
        const later = Promise.resolve().then(() => seen.push(names("12")));
        setTimeout(() => seen.push(names("12")), 1);
        turn--;
        return later.then(() => new Promise(r => setTimeout(r, 30)));
    } });
    await start("/cut file", "12", "cut.png");
    await pass();
    check("another turn of the core: nothing, also on from there", seen, [own("cut.png"), NOTHING, null, NOTHING, NOTHING]);
}
check("no run: nothing", [C.currentRun(), C.stagedUploads("9", 5)], [null, []]);
{
    // Last: it makes the stores a second time, with files of their own.
    const [stores] = await bundle(["cinder/stores"]);
    check("a plugin can't import what gives every run's files", ["stagedUploads", "removeUpload"].filter(n => n in stores), []);
}

done();
