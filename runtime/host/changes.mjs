// What plugins may change of what Discord shows, for gateway.rewrite and gateway.inject on phones.
//   changes.json   event -> field -> the plugins that need it. Nothing else can be changed. "drop": Discord
//                  doesn't get the event at all.
//   below          how far each field can change. A client starts from Discord's own object and takes only these
//                  parts from the plugin, so nothing that Discord sent is lost and nothing else gets in.
import list from "./changes.json" with { type: "json" };

const SILENT = 1 << 12;    // of a message: no sound, no notification
const SPAMMER = 1 << 20;   // of a user
export const LOCAL = 1 << 6;   // of a message: only you can see it

const isList = v => Array.isArray(v);
const isObject = v => !!v && typeof v === "object" && !isList(v);
const has = (flags, bit) => ((flags || 0) & bit) !== 0;
// One bit as the plugin has it, the others as Discord has them.
const take = (flags, now, bit) => (flags || 0) + (has(now, bit) - has(flags, bit)) * bit;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const listed = (kind, type) => Object.keys(list[kind]).includes(type);
export const mayDrop = type => !!list.rewrite[type].drop;

// Which allowed fields the plugins left different: { field: value }.
export function differences(kind, type, before, after) {
    const out = {};
    for (const field of Object.keys(list[kind][type]))
        if (field !== "drop" && after[field] !== undefined && !same(before && before[field], after[field])) out[field] = after[field];
    return out;
}
// Only the allowed fields, whatever came over.
export function allowed(kind, type, changes) {
    const out = {};
    if (isObject(changes)) for (const field of Object.keys(list[kind][type])) if (field !== "drop" && changes[field] !== undefined) out[field] = changes[field];
    return out;
}

// ---- gateway.rewrite: a message on its way to Discord --------------------------------------------------------
// Only this mark can go, never come: it hides messages of people Discord takes for spammers.
function unmarked(own, now) {
    if (!isObject(own) || !isObject(now)) return own;
    const out = { ...own };
    for (const f of ["flags", "public_flags"]) if (has(own[f], SPAMMER) && typeof now[f] === "number" && !has(now[f], SPAMMER)) out[f] = take(own[f], 0, SPAMMER);
    return out;
}
// d as Discord gets it. Fields that Discord didn't send aren't added, except for a mark.
export function rewritten(type, d, changes) {
    const now = allowed("rewrite", type, changes), out = { ...d };
    for (const f of Object.keys(now)) {
        let value;
        if (f === "flags") value = has(now.flags, SILENT) ? take(d.flags, SILENT, SILENT) : undefined;
        else if (!(f in d)) continue;
        else if (f === "author") value = unmarked(d.author, now.author);
        else if (f === "referenced_message") value = isObject(d[f]) && isObject(now[f]) ? { ...d[f], author: unmarked(d[f].author, now[f].author) } : undefined;
        if (value !== undefined) out[f] = value;
    }
    return out;
}
