// Node test: a NoTrack that can't do its work never lets its requests go as they came. On the desktop
// core (it can't stop a request) /science and /metrics/v2 then go as "{}" (its httpRefusable), when
// its handler fails, while it is due when a call is cut off, and while it is on but not running;
// quietly (no note). The core's own default (core/http_guard.h) is told the same.
// Run: node runtime/test/notrackfail_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SCIENCE = "req:POST /science", METRICS = "req:POST /metrics/v2";
const stored = new Map(), toasts = [];
let fallback = null, guarded = {};
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, runJobs: () => { }, waitIO: () => false, toast: m => { toasts.push(String(m)); return true; },
    httpFallback: t => { fallback = String(t); }, httpGuarded: t => { guarded = JSON.parse(t); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /boom|: Error\b/ });
globalThis.nt = { fb: [] };
const [, { default: NoTrack }] = await bundle([{ ts: `
    import definePlugin from "@utils/types";
    // (an ordinary plugin after NoTrack: where a cut would be once NoTrack is through)
    export const After = definePlugin({ name: "After", description: "d", authors: [],
        httpRequest: { "POST /metrics/v2"() { globalThis.nt.fb.push(globalThis.nt.read()); } } });
` }, "plugins/noTrack/index.ts"], { imports: BOOT_IMPORTS });
nt.read = () => fallback;
C.sync();

const real = NoTrack.httpRequest;
const call = (key, path, body) => { fallback = null; return C.http(key, path, 0, JSON.stringify(body)); };
check("NoTrack works: the metrics go emptied", JSON.parse(call(METRICS, "/metrics/v2", { metrics: [{ name: "a" }] })).metrics, []);
check("... and the core knows both routes are to be refused if it is cut off before any JavaScript",
    [guarded[SCIENCE], guarded[METRICS]], ["refuse", "refuse"]);

NoTrack.httpRequest = { ...real, "POST /metrics/v2"() { throw new Error("boom"); }, "POST /science"() { throw new Error("boom"); } };
check("its handler fails on the metrics: \"{}\", not as they came", call(METRICS, "/metrics/v2", { metrics: [{ name: "a" }] }), "{}");
check("... on /science: \"{}\"", call(SCIENCE, "/science", { token: "t", events: [{ type: "channel_opened" }] }), "{}");
check("... quietly: no note", toasts, []);
NoTrack.httpRequest = real;

nt.fb.length = 0;
call(METRICS, "/metrics/v2", { metrics: [{ name: "a" }] });
check("cut off after NoTrack: what it left (emptied); before it, refused", [nt.fb[0] !== null && JSON.parse(nt.fb[0]).metrics], [[]]);

check("a cut off call while NoTrack is due: refused (the core's fallback at the start)",
    (() => { NoTrack.httpRequest = { ...real, "POST /metrics/v2"() { nt.fb.push(fallback); } }; nt.fb.length = 0; call(METRICS, "/metrics/v2", { metrics: [] }); NoTrack.httpRequest = real; return nt.fb[0]; })(), "{}");
// on but not running (as after a start that failed): held back as well
NoTrack.started = false; NoTrack.cinderFailed = true;
check("NoTrack on but not running: the metrics and /science go as \"{}\"",
    [call(METRICS, "/metrics/v2", { metrics: [{ name: "a" }] }), call(SCIENCE, "/science", { token: "t", events: [] })], ["{}", "{}"]);
NoTrack.started = true; NoTrack.cinderFailed = false;
check("crash reports go nowhere through here (the patcher switches Sentry off): no route of NoTrack's", Object.keys(guarded).filter(k => /sentry|crash/i.test(k)), []);
done();
