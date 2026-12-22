// How a message is drawn differently (message.look): what a plugin can say, and what comes out of it.
//   lookFrom(v)                   what a plugin handed over, with only what @api/MessageLooks.js describes
//   together(looks)               those of several plugins as one. Hiding and blurring win
//   looked(record, look, held)    Discord's record as it is drawn: another object, or the same one if nothing changes
//                                 held: "blur" or "hide", as long as a plugin that hides pictures hasn't spoken
// Nothing is ever added to a message, moved or counted differently: Discord looks up a tapped picture by its place.
export const SPOILER = 1 << 3;         // of an attachment
export const HIDDEN = "Hidden picture";   // what VoiceOver reads instead of its description
const MOST = 20, TITLE = 256;          // people and previews in one look; characters of a title
const LISTS = ["attachments", "embeds", "stickerItems", "components"];

const isObject = v => !!v && typeof v === "object" && !Array.isArray(v);
const link = v => typeof v === "string" && /^https:\/\//.test(v) ? v : undefined;
export const isId = v => typeof v === "string" && /^\d{1,20}$/.test(v);

export function lookFrom(v) {
    if (!isObject(v)) return null;
    const out = {};
    if (v.hide === true) out.hide = true;
    if (v.blur === true) out.blur = true;
    const embeds = (Array.isArray(v.embeds) ? v.embeds : []).slice(0, MOST).filter(e => isObject(e) && Number.isInteger(e.index) && e.index >= 0)
        .map(e => ({ index: e.index, url: e.url, title: typeof e.title === "string" && e.title ? e.title.slice(0, TITLE) : undefined, thumbnail: link(e.thumbnail) }))
        .filter(e => e.title || e.thumbnail);
    if (embeds.length) out.embeds = embeds;
    const users = (Array.isArray(v.users) ? v.users : []).filter(u => isObject(u) && isId(u.id)).slice(0, MOST);
    if (users.length) out.users = users;
    if (v.reply === null || isObject(v.reply) && isId(v.reply.id)) out.reply = v.reply;
    return Object.keys(out).length ? out : null;
}

export function together(looks) {
    const all = looks.filter(Boolean);
    if (all.length < 2) return all[0];
    const out = Object.assign({}, ...all);
    for (const f of ["embeds", "users"]) if (out[f]) out[f] = [].concat(...all.map(l => l[f] || []));
    return out;
}

// Discord's records are never changed, only copied, with their class. Defined one by one: an assignment would call what
// the class has under that name.
const put = (o, k, value) => Object.defineProperty(o, k, { value, writable: true, enumerable: true, configurable: true });
function copyWith(o, fields) {
    const out = Object.create(Object.getPrototypeOf(o));
    for (const k of Object.keys(o)) if (!(k in fields)) put(out, k, o[k]);
    for (const k of Object.keys(fields)) put(out, k, fields[k]);
    return out;
}
// The same message without anything that shows a picture, whatever it consists of. This can't fail.
export const bare = record => Object.create(record, Object.fromEntries([...LISTS, "messageSnapshots"].map(f => [f, { value: [], enumerable: true }])));
const isSpoiler = a => ((a.flags || 0) & SPOILER) !== 0 || typeof a.filename === "string" && a.filename.startsWith("SPOILER_");
const blurred = a => isObject(a) && !isSpoiler(a) ? copyWith(a, { flags: (a.flags || 0) | SPOILER, description: HIDDEN }) : a;

// The fields of a message, or of a forwarded one, that are drawn differently.
function fieldsOf(m, hide, blur) {
    const out = {};
    for (const f of LISTS) {
        if (!Array.isArray(m[f]) || !m[f].length) continue;
        if (hide && (f !== "attachments" || hide !== "rest")) out[f] = [];
        else if (blur && f === "attachments" && m[f].some(a => blurred(a) !== a)) out[f] = m[f].map(blurred);
    }
    return out;
}
function previews(own, wishes) {
    let out = own;
    for (const { index, url, title, thumbnail } of wishes) {
        const e = own[index];
        // Another preview is there now: an edit, or Discord has found more links.
        if (!isObject(e) || e.url !== url) continue;
        const fields = {};
        if (title && "rawTitle" in e) fields.rawTitle = title;
        if (thumbnail && isObject(e.thumbnail)) fields.thumbnail = Object.assign({}, e.thumbnail, { url: thumbnail, proxyURL: thumbnail });
        if (!Object.keys(fields).length) continue;
        if (out === own) out = own.slice();
        out[index] = copyWith(out[index], fields);
    }
    return out;
}

export function looked(record, look, held) {
    // Held back: a picture can be shown with a tap, so it is blurred. The rest can't, so it is left out ("rest").
    const hide = look && look.hide ? "all" : held === "hide" ? "rest" : undefined, blur = !!(look && look.blur || held);
    const fields = hide || blur ? fieldsOf(record, hide, blur) : {};
    if ((hide || blur) && Array.isArray(record.messageSnapshots)) {
        let some = false;
        const list = record.messageSnapshots.map(s => {
            const inner = isObject(s) && isObject(s.message) ? fieldsOf(s.message, hide, blur) : {};
            if (!Object.keys(inner).length) return s;
            some = true;
            return copyWith(s, { message: copyWith(s.message, inner) });
        });
        if (some) fields.messageSnapshots = list;
    }
    if (look && look.embeds && Array.isArray(record.embeds) && !fields.embeds) {
        const embeds = previews(record.embeds, look.embeds);
        if (embeds !== record.embeds) fields.embeds = embeds;
    }
    if (look && look.users && Array.isArray(record.mentions)) {
        const more = look.users.map(u => u.id).filter(id => !record.mentions.includes(id));
        if (more.length) fields.mentions = record.mentions.concat([...new Set(more)]);
    }
    // A reply to the same message as before: only a new object makes Discord ask for that message again.
    return Object.keys(fields).length || look && look.reply !== undefined ? copyWith(record, fields) : record;
}
// Whether something was left out that a tap can't bring back.
export const leftOut = (record, now) => {
    const less = (a, b) => LISTS.some(f => Array.isArray(a[f]) && a[f].length > (b[f] || []).length);
    return now !== record && (less(record, now) || (record.messageSnapshots || []).some((s, i) => s.message && less(s.message, now.messageSnapshots[i].message)));
};
