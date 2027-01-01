// A change to a plugin's data reaches the file writer before the call that made it returns, with no timer in between: when
// Discord quits, only what the writer has is written. The saved texts stand in for the file; a new bundle is the next start.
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
// (read at once: a tick here would hide the fault)
const saved = () => JSON.parse(saves.at(-1) ?? "{}").VencordStore ?? {};

await data.set("k", "v1");
check("a change is with the writer when set() returns", saved().k, "v1");
await data.del("remove");
check("so is a deletion", [saved().k, "remove" in saved()], ["v1", false]);
check("the next start has both", await (await bundle("@api/DataStore")).getMany(["k", "remove", "other"]), ["v1", undefined, "keep"]);

let before = saves.length;
await Promise.all(Array.from({ length: 100 }, (_, i) => data.set("n", i)));
check("100 changes at once are one save", saves.length - before, 1);
check("with the last value", saved().n, 99);
await data.setMany([["a", 1], ["b", 2]]);
check("setMany", [saved().a, saved().b], [1, 2]);
await data.update("b", n => n + 4);
check("update", saved().b, 6);
await data.delMany(["a"]);
check("delMany", ["a" in saved(), saved().b], [false, 6]);

let last;
C.timers.setTimeout(() => { last = data.set("fromTimer", 42); }, 0);
C.tick();
await last;
check("a change made in a timer needs no second one", saved().fromTimer, 42);
before = saves.length;
now += 1000;
C.tick();
check("nothing is saved again later", saves.length, before);
await data.del("not there");
check("nor for a deletion of nothing", saves.length, before);

const own = data.createStore("test", "one");
await data.set("foo", true, own);
await data.clear(own);
const next = await bundle("@api/DataStore");
check("clearing one store leaves the others", [await next.keys(own), await next.get("other")], [[], "keep"]);

failNext = true;
check("a save the writer refuses is told to its caller", await data.set("retry", 1).then(() => "", e => e.message), "writer unavailable");
await data.set("after", 2);
check("and the next one has both changes", [saved().retry, saved().after], [1, 2]);
done();
