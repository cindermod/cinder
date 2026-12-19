// Node test: NoTrack's analytics batches (POST /science). Badge tracking off: the request is blocked
// (Vencord stubs its analytics store, nothing is sent). On (the default): only badge events go out.
// Run: node runtime/test/notrack_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin } = await bundle("plugins/noTrack");
C.sync();

const set = (k, v) => stored.set(`NoTrack.${k}`, JSON.stringify(v));
const blocked = () => C.http("block:POST /science", "/science", 0, "");
const science = events => { const r = C.http("req:POST /science", "/science", 0, JSON.stringify({ token: "t", events })); return r ? JSON.parse(r).events : "unchanged"; };
const game = { type: "launch_game", properties: {} };
const stream = { type: "video_stream_started", properties: { context: "stream", participant_type: "streamer" } };
const view = { type: "channel_opened", properties: {} };
const watcher = { type: "video_stream_started", properties: { context: "stream", participant_type: "receiver" } };

check("block hook registered", C.describe().includes("block:POST /science"), true);
check("default (badge tracking on): not blocked", blocked(), "");
check("default: only badge events kept", science([view, game, watcher, stream]), [game, stream]);
check("default: a batch without badge events goes out empty", science([view]), []);
set("allowBadgeTracking", false);
check("badge tracking off: blocked", blocked(), "BLOCK");
set("disableAnalytics", false);
check("analytics allowed: not blocked", blocked(), "");
check("analytics allowed: batch untouched", science([view, game]), "unchanged");
check("metrics still emptied", JSON.parse(C.http("req:POST /metrics/v2", "/metrics/v2", 0, JSON.stringify({ metrics: [{ a: 1 }] }))).metrics, []);

done();
