// Node test: DataStore hands a change to the native file writer on the next timer turn, so a clean
// quit shortly after a change cannot lose it (the writer flushes at exit; a JS timer would not run).
// Run: node runtime/test/datastore_latesave_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000;
const saves = [];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    dataLoad: () => "{}", dataSave: v => { saves.push(v); },
});
const [{ set, get, del }] = await bundle(["@api/DataStore"]);
C.sync();
const turn = async ms => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); now += ms; C.tick?.(); };

await set("k", "v1");
check("nothing written inside the same turn", saves.length, 0);
await turn(1);
check("written 1 ms later, not after 250 ms", saves.length, 1);
check("the saved text has the change", JSON.parse(saves.at(-1)).VencordStore?.k, "v1");

for (let i = 0; i < 100; i++) await set("n", i);
await turn(1);
check("a burst in one turn is one save", saves.length, 2);
check("with the last value", JSON.parse(saves.at(-1)).VencordStore?.n, 99);

await del("k");
await set("late", 1);
await turn(1);
check("a delete and a write just before quitting both reach the writer", [JSON.parse(saves.at(-1)).VencordStore?.k, JSON.parse(saves.at(-1)).VencordStore?.late], [undefined, 1]);
check("reads still see the data", await get("late"), 1);
done();
