// A window that opens by itself at the start (@utils/modal openModalWhenReady): what happens while Discord takes none yet.
// The welcome and the questions about user plugins are in welcome_test and userplugins_test.
// Run: node runtime/test/modal_ready_test.mjs
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let clock = 1000, windows = false;
const on = new Set(), opened = [];
const C = bootCinder({
    now: () => clock,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
    pluginEnabled: p => on.has(p),
    modalOpen: key => { if (windows) opened.push(key); return windows; },
    modalClose: key => { C.modalClosed(key); return true; },
});
const pass = async ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); await new Promise(setImmediate); } };
globalThis.said = [];
globalThis.how = { modalKey: "early" };
await bundle({ ts: `
    import definePlugin from "@utils/types";
    import { openModalWhenReady } from "@utils/modal";
    definePlugin({
        name: "Early", description: "d", authors: [],
        start() {
            if (!globalThis.how) return;
            const { tag = "", ...how } = globalThis.how;
            openModalWhenReady(() => null, {
                ...how,
                onOpen: () => globalThis.said.push("open" + tag),
                onCloseCallback: () => globalThis.said.push("closed"),
                onSeen: () => globalThis.said.push("seen"),
                onUnavailable: () => globalThis.said.push("another way"),
            });
        },
    });
` }, { imports: BOOT_IMPORTS });
const start = () => { on.add("Early"); C.sync(); };
const stop = () => { on.delete("Early"); C.sync(); };
const news = () => globalThis.said.splice(0);

// ---- from a plugin's start()
start();
await pass(700);
check("not ready yet: waits", [opened.splice(0), news()], [[], []]);
windows = true;
await pass(300);
check("ready: opens", [opened.splice(0), news()], [["early"], ["open"]]);
stop();
C.modalClosed("early");
windows = false;
news();

start();
await pass(700);
stop();
windows = true;
await pass(1000);
check("switched off while it waits: nothing opens", [opened.splice(0), news()], [[], []]);
windows = false;
start();
await pass(700);
stop();
start();
await pass(100);
windows = true;
await pass(1000);
check("off and on again: one window", [opened.splice(0), news()], [["early"], ["open"]]);
stop();
C.modalClosed("early");
news();

// ---- off and on again before the first try: the old wait ends, also when nothing takes its place under its key
for (const how of [{ modalKey: "early" }, {}]) {
    globalThis.how = how;
    windows = false;
    start();
    await pass(100);
    stop();
    start();
    await pass(100);
    windows = true;
    await pass(1500);
    const keys = opened.splice(0);
    check(`off and on after 100 ms ${how.modalKey ? "with" : "without"} a key: one window`, [keys.length, news()], [1, ["open"]]);
    stop();
    for (const key of keys) C.modalClosed(key);
    news();
}
globalThis.how = { modalKey: "early" };

// ---- never ready
windows = false;
start();
await pass(11000);
check("never ready: said another way, once", [opened.splice(0), news()], [[], ["another way"]]);
stop();

// ---- Phoenix takes it and drops it
windows = true;
start();
stop();
C.modalClosed("early");
await pass(1000);
check("dropped after the plugin was switched off: not opened again", [opened.splice(0), news()], [["early"], ["open"]]);
start();
C.modalDrawn("early");
C.modalClosed("early");
await pass(1000);
check("closed once it was on the screen: closed, but not seen yet, Discord may be quitting", [opened.splice(0), news()], [["early"], ["open", "closed"]]);
await pass(2500);
check("... Discord is still there: seen, once", news(), ["seen"]);
stop();
start();
C.modalDrawn("early");
C.modalClosed("early");
stop();
await pass(4000);
check("... the plugin was switched off meanwhile: nothing of it runs", [opened.splice(0), news()], [["early"], ["open", "closed"]]);
// Dropped once the plugin runs again: the new start's window comes, and nothing of the old one
globalThis.how = { modalKey: "early", tag: " 1" };
start();
await pass(50);
stop();
globalThis.how = { modalKey: "early", tag: " 2" };
start();
await pass(50);
check("off and on while Phoenix has it: not twice", [opened.splice(0), news()], [["early"], ["open 1"]]);
C.modalClosed("early");
await pass(1000);
check("... dropped then: the new one's comes, once", [opened.splice(0), news()], [["early"], ["open 2"]]);
C.modalDrawn("early");
C.modalClosed("early");
await pass(1000);
check("... and closed it is closed", [opened.splice(0), news()], [[], ["closed"]]);
stop();
start();
await pass(50);
stop();
globalThis.how = null;
start();
await pass(50);
C.modalClosed("early");
await pass(1000);
check("dropped, and the new start opens none: not opened again", [opened.splice(0), news()], [["early"], ["open 2"]]);
stop();
done();
