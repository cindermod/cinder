// DataStore promises must cover the handoff to the file writer even when there is no next timer.
// Synthetic writer snapshots stand in for the last native flush. Reopen through a fresh module.
// Run: node runtime/test/datastore_latesave_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000, failNext = false;
const saves = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    dataLoad: () => saves.at(-1) ?? '{"VencordStore":{"k":"old","remove":true,"other":"keep"}}',
    dataSave: text => {
        if (failNext) { failNext = false; throw new Error("writer unavailable"); }
        saves.push(text);
        return true;
    },
});
const data = await bundle("@api/DataStore");
C.sync();
// Snapshot synchronously, before bundle can run more JS. A tick here would mask the bug.
const snapshot = () => JSON.parse(saves.at(-1) ?? "{}").VencordStore ?? {};
await data.set("k", "v1");
check("edit reaches the writer before the caller resumes", snapshot().k, "v1");
await data.del("remove");
check("a delete survives an immediate quit", [snapshot().k, snapshot().remove], ["v1", undefined]);
check("quit without advancing time", await (await bundle("@api/DataStore")).getMany(["k", "remove", "other"]),
    ["v1", undefined, "keep"]);

const before = saves.length;
const burst = Array.from({ length: 100 }, (_, i) => data.set("n", i));
await Promise.all(burst);
check("a synchronous burst hands off one snapshot", saves.length - before, 1);
check("the burst saves its last value", snapshot().n, 99);
await data.setMany([["a", 1], ["b", 2], [1, "number"], ["1", "string"]]);
check("a batch is ready without a tick", [snapshot().a, snapshot().b], [1, 2]);
await data.update("b", n => n + 4);
check("an update is ready without a tick", snapshot().b, 6);
await data.delMany(["a", "1"]);
check("batch deletion preserves numeric keys", await (await bundle("@api/DataStore")).getMany(["a", 1, "1", "other"]),
    [undefined, "number", undefined, "keep"]);

let last;
C.timers.setTimeout(() => { last = data.set("fromTimer", 42); }, 0);
C.tick();
await last;
check("a write from a timer needs no second tick", snapshot().fromTimer, 42);
const stopped = data.set("last", "stopped");
for (const fn of C.removed) fn("fixture");
check("unloading hands off even an unawaited write", snapshot().last, "stopped");
const afterRemoval = saves.length;
await stopped;
now += 300;
C.tick();
check("a stale save cannot run twice", saves.length, afterRemoval);
const local = data.createStore("test", "one");
await data.set("foo", true, local);
await data.clear(local);
const opened = await bundle("@api/DataStore");
check("clearing one store leaves the others intact", [await opened.keys(local), await opened.get("other")], [[], "keep"]);
failNext = true;
const failed = data.set("retry", "first");
for (const fn of C.removed) fn("fixture");
const retry = data.set("retry", "second");
check("a failed handoff at removal rejects the original write", await failed.then(() => "", e => e.message), "writer unavailable");
await retry;
check("the next write reaches the writer", snapshot().retry, "second");
done();
