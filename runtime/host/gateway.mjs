// What plugins may see of a gateway event on phones: the fields gateway.json names, nothing else.
// The host runs this on its own side, before anything goes to the runtime.
//   gateway.json: { "shapes": { "user": ["id", "username"], ... },
//                   "events": { "MESSAGE_CREATE": ["id", "author:user"], "USER_UPDATE": "user" } }
//     "id"           a text, a number, true, false or null, or a list of them. Never an object.
//     "author:user"  an object of that shape, or a list of them. A shape can contain itself.
//     Both can be named for one field. Everything else is dropped, and so is an event that isn't there:
//     a field Discord adds later doesn't get through by itself.
//   makeFilter(list)(type, d) -> a copy with these fields, or undefined

// Sign-in data, and where voice and stream servers are. The list above is the protection; this is a
// second lock for a field that is named by mistake. Dropped at any depth. "author" is not sign-in data.
export const NEVER = /token|secret|password|mfa|resume.*url|session_id_hash|_session_id|^endpoint$|^auth(?!ors?(_|$))/i;
// What plugins get for a session id: this device, or the others, numbered in the order they came. The
// stores compare them to find this device's voice state and to keep the others apart. A number stays
// the same while the app runs and says nothing about the real id.
export const THIS_DEVICE = "this-device", OTHER_DEVICE = "other-device-";
const DEPTH = 40;

export function makeFilter({ shapes = {}, events }) {
    const compiled = new Map();   // shape name -> Map(field -> { plain, of })
    const fields = names => {
        const out = new Map();
        for (const name of names) {
            const [field, shape] = name.split(":");
            const f = out.get(field) ?? { plain: false, of: null };
            if (shape) f.of = shape; else f.plain = true;
            out.set(field, f);
        }
        return out;
    };
    for (const name of Object.keys(shapes)) compiled.set(name, fields(shapes[name]));
    const of = name => {
        if (!compiled.has(name)) throw new Error(`gateway.json has no shape ${name}`);
        return compiled.get(name);
    };
    for (const list of compiled.values()) for (const f of list.values()) if (f.of) of(f.of);
    const roots = new Map(Object.keys(events).map(type => [type, typeof events[type] === "string" ? of(events[type]) : fields(events[type])]));
    for (const list of roots.values()) for (const f of list.values()) if (f.of) of(f.of);

    let mine;
    // "all" is Discord's own word for all sessions together.
    const others = new Map();
    function session(id) {
        if (id === "all") return id;
        if (id === mine) return THIS_DEVICE;
        if (!others.has(id)) others.set(id, OTHER_DEVICE + (others.size + 1));
        return others.get(id);
    }
    // plain: may be a value; list: the fields when it is an object. undefined: nothing of it may be seen.
    function copy(v, plain, list, depth) {
        if (depth > DEPTH) return undefined;
        if (Array.isArray(v)) return v.map(x => copy(x, plain, list, depth + 1) ?? null);
        if (v === null) return null;
        if (typeof v !== "object") return plain ? v : undefined;
        if (!list) return undefined;
        const out = {};
        for (const k of Object.keys(v)) {
            const f = list.get(k);
            if (!f || NEVER.test(k)) continue;
            const c = k === "session_id" ? (typeof v[k] === "string" ? session(v[k]) : undefined) : copy(v[k], f.plain, f.of && of(f.of), depth + 1);
            if (c !== undefined) out[k] = c;
        }
        return out;
    }
    return (type, d) => {
        // Read on every READY, allowed or not: later events are compared with it.
        if (type === "READY" && d) mine = d.session_id;
        return roots.has(type) ? copy(d, false, roots.get(type), 0) : undefined;
    };
}
