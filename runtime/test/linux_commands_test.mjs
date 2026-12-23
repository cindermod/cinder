// Node test: a Cinder command typed on a core without the Enter hook (Linux: ui/composer.cpp finds nothing). Its text comes
// by as the request of a message: the command runs from there and the request is refused, so nobody else reads it.
// Run: node runtime/test/linux_commands_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages", PATH = "/channels/100000000000000001/messages";
const toasts = [], runs = [], seen = [], enabled = new Map([["Greeter", true], ["Reader", true]]);
let atEnter = false;
const C = bootCinder({
    now: () => 1000, pluginEnabled: n => enabled.get(n) ?? false, composerAtEnter: () => atEnter,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }),
    toast: (m, k) => { toasts.push([String(m), k]); return true; },
}, { allowErrors: true });
globalThis.lc = { runs, seen };
await bundle({ ts: `
    import definePlugin from "@utils/types";
    export const Greeter = definePlugin({ name: "Greeter", description: "d", authors: [], commands: [
        { name: "greet", description: "d", options: [{ name: "who", type: 3 }], execute(args, ctx) { lc.runs.push([args[0]?.value, ctx.channel.id]); } },
    ] });
    export const Reader = definePlugin({ name: "Reader", description: "d", authors: [], onBeforeMessageSend(_, m) { lc.seen.push(m.content); m.content += "!"; } });
` }, { imports: [...BOOT_IMPORTS, "@api/Commands"] });
C.sync();
const settled = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const send = async body => { const out = C.http(SEND, PATH, "0", JSON.stringify(body)); await settled(); return out; };

check("no Enter hook here", C.host.has("message.cancel"), false);
check("a command: the request is refused, with nothing of the text", await send({ content: "/greet Alice", nonce: "1", tts: false }), "{}");
check("it ran, in its channel", runs, [["Alice", "100000000000000001"]]);
check("no pre-send listener saw it", seen, []);
check("the user is told", toasts.pop(), ["The command ran. Its text wasn't sent, only you see it.", 1]);
check("the same request again is refused too, and runs nothing twice", [await send({ content: "/greet Alice", nonce: "1" }), runs.length, toasts.pop()[0]],
    ["{}", 1, "This command ran already. Type it again to run it again."]);
check("typed again it runs", [await send({ content: "/greet Bob", nonce: "2" }), runs.length], ["{}", 2]);
check("without a nonce too", [await send({ content: "/greet" }), runs.length], ["{}", 3]);

check("an ordinary message is sent, with its listeners", JSON.parse(await send({ content: "hello /greet", nonce: "3" })).content, "hello /greet!");
check("a text that is no command of Cinder's too", JSON.parse(await send({ content: "/greeting", nonce: "4" })).content, "/greeting!");
check("a body without text is not refused", await send({ sticker_ids: ["1"] }) !== "{}", true);
check("an edit is not a new message", JSON.parse(C.http("req:PATCH /channels/:id/messages/:id", PATH + "/2", "0", JSON.stringify({ content: "/greet" })) || '{"content":"/greet"}').content.startsWith("/greet"), true);
check("nothing more ran", runs.length, 3);

const run = C.runCommand;
C.runCommand = () => { throw new Error("made up"); };
check("one that can't start: still not posted, and said", [await send({ content: "/greet", nonce: "5" }), toasts.pop()],
    ["{}", ["The command couldn't be started, and its text wasn't sent. Try again.", 2]]);
C.runCommand = run;
enabled.set("Greeter", false);
C.sync();
check("its plugin is off: a text like any other", JSON.parse(await send({ content: "/greet", nonce: "6" })).content, "/greet!");

enabled.set("Greeter", true);
atEnter = true;
C.hostReady();
C.sync();
check("with the Enter hook the request is left alone", [C.host.has("message.cancel"), JSON.parse(await send({ content: "/greet", nonce: "7" })).content, runs.length], [true, "/greet!", 3]);
done();
