// What plugins may change of what Discord shows, for gateway.rewrite and gateway.inject on phones.
//   changes.json   event -> field -> the plugins that need it. Nothing else can be changed. "drop": Discord
//                  doesn't get the event at all.
//   below          how far each field can change. A client starts from Discord's own object and takes only these
//                  parts from the plugin, so nothing that Discord sent is lost and nothing else gets in.
import list from "./changes.json" with { type: "json" };

const SPOILER = 1 << 3;    // of an attachment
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

// ---- Files, link previews, stickers and buttons ------------------------------------------------------------
// The names in what the gateway sends, and in what Discord's React Native client makes of it.
export const SENT = { attachments: "attachments", embeds: "embeds", sticker_items: "sticker_items", components: "components", message_snapshots: "message_snapshots", title: "title", proxy: "proxy_url" };
export const SHOWN = { ...SENT, sticker_items: "stickerItems", message_snapshots: "messageSnapshots", title: "rawTitle", proxy: "proxyURL" };
export const MEDIA = ["attachments", "embeds", "sticker_items", "components"];

const link = v => typeof v === "string" && /^https:\/\//.test(v);
function preview(own, now, names) {
    const out = { ...own };
    if (typeof now.title === "string" && names.title in own) out[names.title] = now.title;
    if (isObject(own.thumbnail) && isObject(now.thumbnail) && link(now.thumbnail.url) && now.thumbnail.url !== own.thumbnail.url)
        out.thumbnail = { ...own.thumbnail, url: now.thumbnail.url, [names.proxy]: link(now.thumbnail.proxy_url) ? now.thumbnail.proxy_url : now.thumbnail.url };
    return out;
}
// The new value of one of MEDIA, or undefined when it can't be made from Discord's own.
//   now    what the plugins want, as the gateway writes it
//   own    Discord's own list for it
export function media(field, now, own, names) {
    if (!isList(now)) return undefined;
    if (!now.length) return [];
    if (!isList(own) || !own.length) return undefined;
    // Buttons are Discord's or they aren't there: one that a plugin made up would send something when pressed.
    if (field === "components") return own;
    if (field === "embeds") return own.length === now.length && now.every(isObject) ? own.map((o, i) => preview(o, now[i], names)) : undefined;
    const out = [];
    for (const n of now) {
        const o = own.find(x => isObject(n) && x.id === n.id);
        if (o) out.push(field === "attachments" && has(o.flags, SPOILER) !== has(n.flags, SPOILER) ? { ...o, flags: take(o.flags, n.flags, SPOILER) } : o);
    }
    return out.length ? out : undefined;
}
// A message in a forwarded one keeps everything else, with its class.
const copyWith = (o, fields) => Object.assign(Object.create(Object.getPrototypeOf(o)), o, fields);
export function snapshots(now, own, names) {
    if (!isList(own) || !own.length || !isList(now) || now.length !== own.length) return undefined;
    return own.map((s, i) => {
        const wish = now[i] && now[i].message;
        if (!isObject(s) || !isObject(s.message) || !isObject(wish)) return s;
        const fields = {};
        for (const f of MEDIA) {
            const value = media(f, wish[f], s.message[names[f]], names);
            if (value && names[f] in s.message) fields[names[f]] = value;
        }
        return copyWith(s, { message: copyWith(s.message, fields) });
    });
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
        else value = f === "message_snapshots" ? snapshots(now[f], d[f], SENT) : media(f, now[f], d[f], SENT);
        if (value !== undefined) out[f] = value;
    }
    return out;
}
