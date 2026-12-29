// Vencord's DataStore (idb-keyval API), kept in %LOCALAPPDATA%\Cinder\datastore.json.
// Like IndexedDB's structured clone, Maps, Sets, Dates and BigInts survive a round trip (stored
// as tagged JSON). Values are copied on set and on get.
// A batch of writes shares one handoff to the native writer. No plugin timer owns it.
const N = globalThis.__native;

let data = null;
let readOnly = false;   // the file could not be read nor set aside: never written this session
function db() {
    if (data) return data;
    let error = null;
    try {
        data = JSON.parse(N.dataLoad() ?? "{}", revive) ?? {};
        if (typeof data !== "object" || Array.isArray(data)) error = "not an object";
    } catch (e) { error = e; }
    if (error) {
        // Every plugin's data is in this one file: an unreadable one is set aside (renamed to
        // datastore.json.bad-<time>) before anything is saved over it; if that fails, nothing is.
        const kept = N.dataKeepBad?.();
        if (typeof kept === "string" && kept) console.error(`[DataStore] datastore.json could not be read; kept as ${kept}, starting empty`);
        else {
            readOnly = true;
            console.error(`[DataStore] datastore.json could not be read nor set aside: changes are not saved this session, so it is not overwritten`);
        }
        data = {};
    }
    // The old format made 1 and "1" indistinguishable. Keep each such key
    // listed once, as text, but let either spelling read it until a write.
    if (!data.CinderNumbers) {
        const legacy = {};
        for (const [name, values] of Object.entries(data)) {
            const keys = Object.keys(values ?? {}).filter(k => String(Number(k)) === k);
            if (keys.length) legacy[name] = new Set(keys);
        }
        data.CinderNumbers = { legacy };
    }
    return data;
}

let pending = null;
function flush() {
    const batch = pending;
    if (!batch) return;
    pending = null;
    // Unloading may call flush before the queued job. Report its failure to the original caller too.
    try { N.dataSave(encode(data)); }
    catch (error) { batch.error = error; }
}
// Finish before the mutation's promise resolves, even inside the last timer before a clean quit.
// Synchronous writes share a snapshot. The native writer handles the file off the JS thread.
function save() {
    if (!data || readOnly) return;
    if (!pending) {
        const batch = pending = {};
        batch.done = Promise.resolve().then(() => {
            if (pending === batch) flush();
            if (Object.hasOwn(batch, "error")) throw batch.error;
        });
    }
    return pending.done;
}
// stop() can ask for a save without awaiting it. Deliver it before the file goes away.
globalThis.__cinder.removed?.add(flush);

const TAG = "__cinderType";
function tag(v) {
    if (v instanceof Map) return { [TAG]: "Map", v: [...v].map(([k, x]) => [tag(k), tag(x)]) };
    if (v instanceof Set) return { [TAG]: "Set", v: [...v].map(tag) };
    if (v instanceof Date) return { [TAG]: "Date", v: v.getTime() };
    if (typeof v === "bigint") return { [TAG]: "BigInt", v: String(v) };
    if (Array.isArray(v)) return v.map(tag);
    if (v && typeof v === "object") { const o = {}; for (const k in v) o[k] = tag(v[k]); return o; }
    return v;
}
function revive(_, v) {
    if (!v || typeof v !== "object" || !(TAG in v)) return v;
    switch (v[TAG]) {
        case "Map": return new Map(v.v);
        case "Set": return new Set(v.v);
        case "Date": return new Date(v.v);
        case "BigInt": return BigInt(v.v);
    }
    return v;
}
const encode = v => JSON.stringify(tag(v));
const clone = v => v === undefined ? undefined : JSON.parse(encode(v), revive);
const toJson = clone;

function storeOf(store) { return store ?? defaultStore; }
const defaultStore = { name: "VencordStore" };

// Older files contain only string keys. Keep those stores in place. Numeric
// keys have their own buckets so 1 and "1" can coexist. createStore names
// always contain a slash, so none can be the top-level CinderNumbers field.
function bucket(store, key, create = false) {
    const d = db(), name = storeOf(store).name;
    const stores = typeof key === "number" ? d.CinderNumbers : d;
    if (create) stores[name] ??= {};
    return stores?.[name];
}

function allKeys(store) {
    const numbers = Object.keys(bucket(store, 0) ?? {}).map(Number).sort((a, b) => a - b);
    return numbers.concat(Object.keys(bucket(store, "") ?? {}));
}

const legacy = store => db().CinderNumbers.legacy[storeOf(store).name];
function read(key, store) {
    if (typeof key === "number" && legacy(store)?.has(String(key))) key = String(key);
    return clone(bucket(store, key)?.[key]);
}
function writeCopy(key, copy, store) {
    bucket(store, key, true)[key] = copy;
    legacy(store)?.delete(String(key));
}
function remove(key, store) {
    if (legacy(store)?.delete(String(key))) key = String(key);
    const b = bucket(store, key);
    if (!b || !(key in b)) return false;
    return delete b[key];
}

export function createStore(dbName, storeName) { return { name: `${dbName}/${storeName}` }; }
export async function get(key, store) { return read(key, store); }
export async function getMany(keys, store) { return keys.map(k => read(k, store)); }
export async function set(key, value, store) { writeCopy(key, toJson(value), store); return save(); }
// Reading a batch or copying a value can throw. Finish both before changing
// any keys, since a save scheduled by an earlier call can still run.
export async function setMany(entries, store) {
    const copies = [];
    for (const [k, v] of entries) copies.push([k, toJson(v)]);
    if (!copies.length) return;
    const target = { name: storeOf(store).name };
    for (const [k, copy] of copies) writeCopy(k, copy, target);
    return save();
}
export async function update(key, updater, store) { writeCopy(key, toJson(updater(read(key, store))), store); return save(); }
export async function del(key, store) { if (remove(key, store)) return save(); }
export async function delMany(keys, store) {
    const batch = [...keys];
    if (!batch.length) return;
    const target = { name: storeOf(store).name };
    let changed = false;
    for (const k of batch) if (remove(k, target)) changed = true;
    if (changed) return save();
}
export async function clear(store) {
    const d = db(), name = storeOf(store).name;
    delete d[name];
    delete d.CinderNumbers[name];
    delete d.CinderNumbers.legacy[name];
    return save();
}
export async function keys(store) { return allKeys(store); }
export async function values(store) { return allKeys(store).map(k => read(k, store)); }
export async function entries(store) { return allKeys(store).map(k => [k, read(k, store)]); }
