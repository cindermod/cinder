// A start with plugins and themes off (core/safe_mode.h): nothing of a plugin runs, nothing saved changes, and one
// notice says why, what isn't protected and where to turn a plugin off.
// Run: node runtime/test/safemode_test.mjs
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const saved = new Map();
async function session(safe, states) {
    const notices = [], started = [];
    globalThis.startedHere = started;
    const C = bootCinder({
        now: () => 1000,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", ...(safe ? { safe } : {}), ...(states ? { states } : {}) }),
        // core/settings.cpp: cinder_plugin_block_rest
        pluginEnabled: (p, def) => safe && p !== "NoTrack" ? false : saved.has(p + ".enabled") ? saved.get(p + ".enabled") === "true" : def,
        settingGet: (p, k) => saved.get(p + "." + k),
        settingSet: (p, k, v) => { saved.set(p + "." + k, v); return true; },
        noticeShow: (id, text) => { notices.push(text); return true; },
    });
    await bundle({ ts: `
        import definePlugin from "@utils/types";
        const start = name => () => { globalThis.startedHere.push(name); };
        definePlugin({ name: "Pins", description: "d", authors: [], start: start("Pins") });
        definePlugin({ name: "Quiet", description: "d", authors: [], protects: "that you are typing", start: start("Quiet") });
        definePlugin({ name: "Files", description: "d", authors: [], protects: "file names", start: start("Files") });
        definePlugin({ name: "Order", description: "d", authors: [], requires: ["hook.Order"], start: start("Order") });
        definePlugin({ name: "Keys", description: "d", authors: [], requires: ["keys"], start: start("Keys") });
        definePlugin({ name: "NoTrack", description: "d", authors: [], required: true, protects: "you from tracking", start: start("NoTrack") });
    ` }, { imports: BOOT_IMPORTS });
    const lacks = JSON.parse(C.hostReady()).map(p => p.name);
    C.sync();
    const page = Object.fromEntries(JSON.parse(C.describe()).map(p => [p.name, p]));
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "100000000000000001", username: "alice" } } }));
    return { notices, started, page, ready, lacks };
}
for (const [k, v] of Object.entries({ "Cinder.welcomeSeen": "true", "Pins.enabled": "true", "Quiet.enabled": "true" })) saved.set(k, v);

let s = await session();
s.ready();
check("an ordinary start", [s.started.toSorted(), s.notices], [["NoTrack", "Pins", "Quiet"], []]);

for (const [safe, first] of [["crashed", "Discord closed right after its last starts, so Cinder's plugins and themes are off this time."],
    ["asked", "Cinder's plugins and themes are off this time."]]) {
    const before = JSON.stringify([...saved]);
    s = await session(safe);
    check(`${safe}: only what Cinder needs runs`, s.started, ["NoTrack"]);
    check(`${safe}: the pages keep their switches`, Object.values(s.page).filter(p => "off" in p || "unusable" in p), []);
    check(`${safe}: nothing before the connection`, s.notices, []);
    s.ready(); s.ready();
    check(`${safe}: one notice, with what isn't protected`, s.notices,
        [`${first} Turn off the one you added or changed last in User Settings → Cinder Settings → Plugins, then restart Discord. Not protected until then: that you are typing (Quiet).`]);
    check(`${safe}: nothing saved changes`, JSON.stringify([...saved]), before);
}
// Such a start leaves the plugins' native sides out, so nobody knows whether their hooks could go in: that isn't "Linux can't".
s = await session("asked", { "keys": "no" });
check("a hook that was left out isn't called missing, a part that is missing is", s.lacks, ["Keys"]);
s = await session(undefined, { "keys": "no" });
check("... in an ordinary start both are", s.lacks, ["Order", "Keys"]);
saved.set("Quiet.enabled", "false");
s = await session("asked");
s.ready();
ok("nothing to protect: not mentioned", s.notices.length === 1 && !s.notices[0].includes("protected"));
done();
