// Node test: where a plugin is between off and on (js/cinder.js, "where a plugin is between off and on"). Whatever ends a
// start or a stop, the plugin is then off, running or failed: its switch works again, and nothing of it goes on while it is off.
// A call is cut off as in Cinder: node's time limit can't be caught either, and no finally runs.
// Run: node runtime/test/lifecycle_test.mjs (needs npm install in runtime/tools).
import vm from "node:vm";
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages";
let now = 1000;
const off = new Set(), offs = {}, pages = {}, notices = new Map(), logs = [], toasts = [];
const C = bootCinder({
    now: () => now, pluginEnabled: n => !off.has(n), pluginOffs: n => offs[n] ?? 0, pluginState: (n, line) => { pages[n] = line; },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }),
    runJobs: () => { }, composerAtEnter: () => true, httpGuarded: () => { }, toast: t => { toasts.push(t); return true; }, log: (l, t) => { logs.push(`${l} ${t}`); },
    noticeShow: (id, text) => { notices.set(id, text); return true; }, noticeClear: id => { notices.delete(id); },
}, { allowErrors: true });
const P = globalThis.co = { hang: "", said: [], ticks: 0, late: null };
const [T] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";
    const P = globalThis.co;
    const step = (name, what) => { P.said.push(name + " " + what); if (P.hang.split(", ").includes(name + " " + what)) for (;;); };
    export const make = (name, more = {}, own = (_, m) => { m.content += "?"; }) => definePlugin({ name, description: "d", authors: [], ...more,
        start() { setInterval(() => P.ticks++, 1000); addMessagePreSendListener(own); step(name, "start"); if (P.throws) throw new Error("boom"); return P.late; },
        stop() { step(name, "stop"); removeMessagePreSendListener(own); },
        onBeforeMessageSend(_, m) { m.content += "!"; } });
    export const Plain = make("Plain");
    export const Guard = make("Guard", { protects: "words" });
` }], { imports: BOOT_IMPORTS });

const turnOn = name => { off.delete(name); };
const turnOff = name => { if (!off.has(name)) { off.add(name); offs[name] = (offs[name] ?? 0) + 1; } };
// One call from the core, cut off when it takes too long. The next one begins with afterInterrupt.
let run;
globalThis.coRun = () => run();
function call(f) {
    run = f;
    try { vm.runInThisContext("coRun()", { timeout: 60 }); } catch (e) { if (e?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw e; C.afterInterrupt(); }
}
const sync = name => call(() => C.syncOne(name)), tick = (ms = 1) => { now += ms; call(() => C.tick()); };
const ticksIn3 = () => { const t = P.ticks; for (let i = 0; i < 3; i++) tick(1000); return P.ticks - t; };
let nonce = 0;
const sent = () => { const r = C.http(SEND, "/channels/1/messages", 0, JSON.stringify({ content: "hi", nonce: String(++nonce) })); return r === "{}" ? "refused" : r ? JSON.parse(r).content : "hi"; };
const state = p => C.lifeOf(p).state;
const reset = () => { P.hang = ""; P.said = []; toasts.length = 0; };
for (const p of [T.Plain, T.Guard]) { off.add(p.name); sync(p.name); }

// ---- on and off ----
turnOn("Plain"); sync("Plain");
check("on: it runs", [state(T.Plain), T.Plain.started, ticksIn3(), sent()], ["running", true, 3, "hi?!"]);
turnOff("Plain"); sync("Plain");
check("off: stop() once, no timer, no listener", [state(T.Plain), T.Plain.started, P.said, ticksIn3(), sent()], ["off", false, ["Plain start", "Plain stop"], 0, "hi"]);

// ---- a start that is cut off ----
reset(); P.hang = "Plain start";
turnOn("Plain"); sync("Plain");
check("a start that is cut off: not on", [state(T.Plain), T.Plain.started], ["cut", false]);
tick();
check("... from the next turn it has failed: stop() ran, its timer and its listeners are gone, its page says it",
    [state(T.Plain), P.said, ticksIn3(), sent(), pages.Plain], ["failed", ["Plain start", "Plain stop"], 0, "hi", "Not running: it couldn't start in time. Switch it off and on to try again"]);
sync("Plain"); tick();
check("... and isn't tried again by itself", P.said.length, 2);
P.hang = "";
turnOff("Plain"); sync("Plain");
check("... switched off: off, and its page says nothing", [state(T.Plain), pages.Plain], ["off", ""]);
turnOn("Plain"); sync("Plain");
check("... on again: it runs, each part of it once", [state(T.Plain), ticksIn3(), sent()], ["running", 3, "hi?!"]);

// ---- a stop that is cut off ----
reset(); P.hang = "Plain stop";
turnOff("Plain"); sync("Plain"); tick();
check("a stop that is cut off: off, stop() isn't called a second time, nothing of it goes on, its page says it",
    [state(T.Plain), P.said, ticksIn3(), sent(), pages.Plain],
    ["off", ["Plain stop"], 0, "hi", "It took too long to stop, so Cinder ended it. If something of it is still there, restart Discord"]);
P.hang = "";
turnOn("Plain"); sync("Plain");
check("... on again: a message is changed once", [state(T.Plain), sent(), pages.Plain], ["running", "hi?!", ""]);
P.hang = "Plain stop";
turnOff("Plain"); sync("Plain"); turnOn("Plain"); P.hang = ""; tick();
check("... switched on before the clean-up: it starts after it", [state(T.Plain), ticksIn3(), sent()], ["running", 3, "hi?!"]);
turnOff("Plain"); sync("Plain");

// ---- a start that is cut off, and its stop() too ----
reset(); P.hang = "Plain start, Plain stop";
turnOn("Plain"); sync("Plain"); tick(); tick();
check("a start and then its stop() cut off: failed all the same", [state(T.Plain), P.said, ticksIn3(), sent()], ["failed", ["Plain start", "Plain stop"], 0, "hi"]);
turnOff("Plain"); sync("Plain");

// ---- one that protects something ----
reset(); P.hang = "Guard start";
turnOn("Guard"); sync("Guard");
check("a protecting plugin's start cut off: what it protects is held back", [state(T.Guard), sent()], ["cut", "refused"]);
P.hang = ""; tick();
check("... it starts once more", [state(T.Guard), P.said, notices.size, sent()], ["running", ["Guard start", "Guard stop", "Guard start"], 0, "hi?!"]);
turnOff("Guard"); sync("Guard");
reset(); P.hang = "Guard start";
turnOn("Guard"); sync("Guard"); tick(); tick();
check("... cut off again: failed, held back, and a notice, a toast and its page say it",
    [state(T.Guard), P.said.filter(s => s.endsWith("start")).length, sent(), [...notices.values()], toasts.slice(0, 1), pages.Guard],
    ["failed", 2, "refused", ["Guard couldn't start in time, so Cinder holds back what it would check (words). Switch it off and on to try again."],
        ["Guard couldn't start in time, so it doesn't protect words yet. Switch it off and on."],
        "Not running: it couldn't start in time. What it protects is held back until it is switched off and on"]);
turnOff("Guard"); sync("Guard");
check("... switched off: nothing is held back and no notice stays", [state(T.Guard), sent(), notices.size, pages.Guard], ["off", "hi", 0, ""]);
reset(); P.hang = "Guard start";
turnOn("Guard"); sync("Guard"); tick(); turnOff("Guard"); tick();
check("switched off during its second start: off, without a notice", [state(T.Guard), notices.size, toasts.length, sent()], ["off", 0, 0, "hi"]);
P.hang = "";
turnOn("Guard"); sync("Guard");
check("... and on again: it starts", [state(T.Guard), sent()], ["running", "hi?!"]);

// ---- off and on between two looks ----
reset();
turnOff("Guard"); turnOn("Guard"); sync("Guard");
check("off and on again between two looks: stopped and started", [state(T.Guard), P.said], ["running", ["Guard stop", "Guard start"]]);
turnOff("Guard"); sync("Guard");
reset(); P.throws = true;
turnOn("Guard"); sync("Guard");
check("a start() that threw: failed", [state(T.Guard), P.said, notices.size], ["failed", ["Guard start", "Guard stop"], 1]);
P.throws = false; sync("Guard");
check("... left as it is", [state(T.Guard), P.said.length], ["failed", 2]);
turnOff("Guard"); turnOn("Guard"); sync("Guard");
check("... off and on again between two looks: it runs, and the notice is gone", [state(T.Guard), notices.size, sent(), pages.Guard], ["running", 0, "hi?!", ""]);
turnOff("Guard"); sync("Guard");

// ---- a start that goes on after it returned ----
reset();
let fail;
const waits = () => { P.late = new Promise((_, no) => { fail = no; }); };
waits(); turnOn("Plain"); sync("Plain");
fail(new Error("late")); await new Promise(r => setImmediate(r));
check("a start that fails later: the plugin runs on, its page says it", [state(T.Plain), pages.Plain],
    ["running", "Its start ended with an error, so part of it may not work. Switch it off and on to try again"]);
waits(); turnOff("Plain"); turnOn("Plain"); sync("Plain");
const first = fail;
waits(); turnOff("Plain"); turnOn("Plain"); sync("Plain");
first(new Error("late")); await new Promise(r => setImmediate(r));
check("... one from an earlier start says nothing about this one", [state(T.Plain), pages.Plain], ["running", ""]);
fail(new Error("late")); await new Promise(r => setImmediate(r));
P.late = null; turnOff("Plain"); sync("Plain");
check("... switched off: its page says nothing", pages.Plain, "");

// ---- replaced or removed meanwhile ----
const file = (name, version, before) => { C.beginUser("{}", JSON.stringify(before), "[]"); T.make(name, { version, protects: "words" }); };
const user = () => C.plugins.find(p => p.name === "User");
reset(); turnOn("User");
file("User", "1", []); C.endUser("1", "");
P.hang = "User start"; sync("User");
const old = user();
P.hang = ""; P.said = [];
file("User", "2", ["User"]); call(() => C.endUser("1", ""));
sync("User"); tick();
check("a newer file while the old one's cut off start waits for its clean-up: only the new one runs",
    [user().version, state(user()), state(old), P.said, ticksIn3(), notices.size], ["2", "running", "off", ["User stop", "User start"], 3, 0]);
reset(); P.hang = "User stop";
file("User", "3", ["User"]); call(() => C.endUser("1", ""));
check("a newer file, and the old one's stop() is cut off: endUser goes on where it was", [user().version, !!JSON.parse(C.endUser("1", "")).find(p => p.name === "User"), user().version], ["2", true, "3"]);
P.hang = ""; sync("User"); tick();
check("... the new one runs, and its timer alone", [state(user()), P.said, ticksIn3(), sent()], ["running", ["User stop", "User start"], 3, "hi?!"]);
reset(); P.throws = true; turnOff("User"); turnOn("User"); sync("User");
check("a file that failed has its notice", [state(user()), notices.size], ["failed", 1]);
P.throws = false; file("User", "4", ["User"]); C.endUser("1", ""); sync("User");
check("... a newer file takes it away", [state(user()), notices.size, pages.User], ["running", 0, ""]);
reset(); P.hang = "User stop";
call(() => C.removeUsers('["User"]')); call(() => C.removeUsers('["User"]')); tick();
check("taken away while its stop() is cut off: gone, and it doesn't come back", [user() === undefined, P.said, ticksIn3(), sent()], [true, ["User stop"], 0, "hi"]);

done();
