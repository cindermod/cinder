// Node test: what plugin-dev.log gets (js/cinder.js, core/dev_log.h): everything, with the plugin's name, and only when
// the core has it open. cindercore.log has the same few words in both cases.
// Run: node runtime/test/dev_log_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const PLUGIN = { ts: `
    import definePlugin from "@utils/types";
    export const Loud = definePlugin({ name: "Loud", description: "d", authors: [], start() {
        console.log("hello", { from: "Alice" });
        console.warn("odd:", "Alice wrote this", 7);
        console.error("broke:", new TypeError("Alice wrote https://example.com/alice?q=1", { cause: new Error("before") }));
        const own = new Error("its own cause"); own.cause = own;
        console.error("circle:", own);
        throw new RangeError("Alice again");
    } });
` };
async function run(devLog) {
    const log = [], dev = [];
    const native = { now: () => 1000, pluginEnabled: () => true, log: (l, t) => log.push(`${l} ${t}`) };
    if (devLog !== undefined) native.devLog = (level, t) => { dev.push(`${level} ${t}`); return devLog; };
    const C = bootCinder(native, { allowErrors: true });
    await bundle(PLUGIN, { imports: BOOT_IMPORTS });
    C.sync();
    // (where the test's own bundle is, differs)
    return { log: log.filter(l => /Loud|hello|odd|broke|circle/.test(l)).map(l => l.split("\n")[0]), dev };
}
const none = await run(undefined), off = await run(false), on = await run(true);
check("off, or a core without it: nothing is handed over after the first no", [none.dev.length, off.dev.length], [0, 1]);
check("cindercore.log is the same with and without it", [on.log, off.log], [none.log, none.log]);
ok("... and has none of the texts", none.log.length === 6 && !/wrote|again|example|before|its own/.test(none.log.join()), JSON.stringify(none.log));
ok("a log line, with the plugin's name", on.dev.includes('log [Loud] hello {"from":"Alice"}'), JSON.stringify(on.dev));
ok("a warning, all of it", on.dev.includes("warn [Loud] odd: Alice wrote this 7"));
ok("an error: its text, its places and its cause", on.dev.some(l => /^error \[Loud\] broke: TypeError: Alice wrote https:\/\/example\.com\/alice\?q=1\n[^]*\n\s+at [^]*\ncaused by Error: before\n/.test(l)));
ok("one that is its own cause isn't lost", on.dev.some(l => l.startsWith("error [Loud] circle: Error: its own cause\n")), JSON.stringify(on.dev));
ok("one that nobody caught", on.dev.some(l => /^error .*Loud.*RangeError: Alice again\n/.test(l)), JSON.stringify(on.dev));
done();
