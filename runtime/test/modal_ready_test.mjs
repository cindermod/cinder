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
await bundle({ ts: `
    import definePlugin from "@utils/types";
    import { openModalWhenReady } from "@utils/modal";
    definePlugin({
        name: "Early", description: "d", authors: [],
        start() {
            openModalWhenReady(() => null, {
                modalKey: "early",
                onOpen: () => globalThis.said.push("open"),
                onCloseCallback: seen => globalThis.said.push("closed " + seen),
                onUnavailable: () => globalThis.said.push("another way"),
            });
        },
    });
` }, { imports: BOOT_IMPORTS });
const start = () => { on.add("Early"); C.sync(); };
const stop = () => { on.delete("Early"); C.sync(); };
const news = () => said.splice(0);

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
check("closed once it was on the screen: closed", [opened.splice(0), news()], [["early"], ["open", "closed true"]]);
stop();
done();
