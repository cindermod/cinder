// What plugins may see of a gateway event on phones: the fields gateway.json names, nothing else.
// The host runs this on its own side, before anything goes to the runtime.
//   gateway.json: { "events": { "MESSAGE_CREATE": ["id", "author.id", "embeds"] } }
//     "author.id" goes through arrays too; "embeds" is everything in it; an event that isn't there isn't passed on.
//   makeFilter(events)(type, d) -> a copy with these fields, or undefined

// Sign-in data. Dropped at any depth, also inside a field that is allowed.
export const NEVER = /token|secret|password|mfa|resume_gateway_url|session_id_hash|^auth/i;
// This device's session and the others. The stores compare them to find this device's voice state.
export const THIS_DEVICE = "this-device", OTHER_DEVICE = "other-device";

export function makeFilter(events) {
    const trees = {};
    for (const type of Object.keys(events)) {
        const tree = trees[type] = {};
        for (const path of events[type]) {
            const parts = path.split(".");
            let at = tree;
            parts.forEach((p, i) => { at = at[p] = i === parts.length - 1 ? true : at[p] && at[p] !== true ? at[p] : {}; });
        }
    }
    let mine;
    const session = id => id === mine ? THIS_DEVICE : OTHER_DEVICE;
    function copy(v, tree) {
        if (Array.isArray(v)) return v.map(x => copy(x, tree));
        if (!v || typeof v !== "object") return tree === true ? v : undefined;
        const out = {};
        for (const k of Object.keys(v)) {
            const sub = tree === true ? true : Object.prototype.hasOwnProperty.call(tree, k) ? tree[k] : undefined;
            if (sub === undefined || NEVER.test(k)) continue;
            if (k === "session_id") { if (typeof v[k] === "string") out[k] = session(v[k]); continue; }
            const c = copy(v[k], sub);
            if (c !== undefined) out[k] = c;
        }
        return out;
    }
    return (type, d) => {
        // Read on every READY, allowed or not: later events are compared with it.
        if (type === "READY" && d) mine = d.session_id;
        return Object.prototype.hasOwnProperty.call(trees, type) ? copy(d, trees[type]) : undefined;
    };
}
