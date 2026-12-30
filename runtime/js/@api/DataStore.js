// Vencord's DataStore (idb-keyval API), kept in %LOCALAPPDATA%\Cinder\datastore.json.
// Like IndexedDB's structured clone, Maps, Sets, Dates and BigInts survive a round trip (stored
// as tagged JSON). Values are copied on set and on get.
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
    return data;
}

// The file writer gets a change before the call that made it returns, and writes on a thread of its own. No timer in
// between: Discord can quit before it runs, and at the end only what the writer has is written. Changes made in one go
// share one save.
let saving = null;
function save() {
    if (readOnly) return;
    return saving ??= Promise.resolve().then(() => {
        saving = null;
        N.dataSave(encode(data));
    });
}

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

function bucket(store, create) {
    const d = db(), name = storeOf(store).name;
    if (!d[name] && create) d[name] = {};
    return d[name];
}

export function createStore(dbName, storeName) { return { name: `${dbName}/${storeName}` }; }
export async function get(key, store) { return clone(bucket(store, false)?.[key]); }
export async function getMany(keys, store) { const b = bucket(store, false); return keys.map(k => clone(b?.[k])); }
export async function set(key, value, store) { bucket(store, true)[key] = toJson(value); return save(); }
export async function setMany(entries, store) { const b = bucket(store, true); for (const [k, v] of entries) b[k] = toJson(v); return save(); }
export async function update(key, updater, store) { const b = bucket(store, true); b[key] = toJson(updater(clone(b[key]))); return save(); }
export async function del(key, store) { const b = bucket(store, false); if (b && key in b) { delete b[key]; return save(); } }
export async function delMany(keys, store) { const b = bucket(store, false); if (b) { for (const k of keys) delete b[k]; return save(); } }
export async function clear(store) { delete db()[storeOf(store).name]; return save(); }
export async function keys(store) { return Object.keys(bucket(store, false) ?? {}); }
export async function values(store) { return Object.values(bucket(store, false) ?? {}).map(clone); }
export async function entries(store) { return Object.entries(bucket(store, false) ?? {}).map(([k, v]) => [k, clone(v)]); }
