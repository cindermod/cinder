// The names of files, from the upload to the message.
//
// Discord names a file three times: in its own object, when it asks for a place to upload it, and in the request that
// sends it. It may set the first again after the plugins (it does, while uploading), and not every way of sending a file
// goes through the plugins. What counts is what they made of the name in the upload. The place that Discord gives for it
// comes back in every request that uses the file, so there each file gets exactly that name, whatever is sent.
import { endingOf } from "../../../js/cinder/fileTypes.js";

const LIMIT = 300;
const places = new Map();   // the place of an upload -> the name it was uploaded under

const ending = name => endingOf(unmarked(name));

const base = name => name.slice(0, name.length - ending(name).length);
// Discord hides a picture until it is tapped when its name starts with this. That mark is the user's, and stays whatever
// name the file gets: without it, everybody would see what was hidden.
const SPOILER = "SPOILER_";
const markOf = name => name.startsWith(SPOILER) ? SPOILER : "";
const unmarked = name => name.slice(markOf(name).length);

// What a plugin named a file stays in Discord's own object, so the user sees it. Only the ending follows, when Discord
// converts a picture or a video, and the mark of a spoiler, when the user sets it or takes it away.
export function rename(file, name) {
    const device = file.filename;
    let now = markOf(device) + unmarked(name);
    Object.defineProperty(file, "filename", {
        configurable: true, enumerable: true, get: () => now,
        set(next) {
            if (typeof next !== "string" || next === device) return;
            const own = unmarked(now);
            if (base(unmarked(next)) === base(own)) now = next;
            else now = (markOf(next) || markOf(now)) + (ending(next) ? base(own) + ending(next) : own);
        },
    });
}

// "Send anyway": this one message goes although its files keep their names, so their uploads may go too. That belongs to
// the file objects of that message and to its chat, not to a name: another file can have the same, and Discord may convert
// this one first and name it anew. An upload request only has a name and a size, so the object notes when its name is read:
// Discord does that while it makes the request for this file. A request that comes in the same moment, in this chat, with
// this name and size, is this file's. Nothing is ever put into the name or the request, so there is nothing that could
// get out: whoever else reads the name (Discord's uploader, its events, a draft, a label) gets the file's own. If Discord
// should make its requests in another way, no file is recognised, and the user is asked once more.
//
// It lasts as long as its message: until the request that sends it, until it fails or is cancelled, or until one of its
// files is sent anew. A long video may take its time to convert, so the clock is only there for a message that never ends
// in any way we hear of. What happens in other messages doesn't touch it. Each file counts once, and nothing is saved.
const passes = new Map();   // file -> { read, message, end }
const MOMENT = 5;           // steps of Discord's own code between reading the name and asking: it may await something
const LONGEST = 2 * 3600000, AFTER = 600000;   // for a message we hear nothing of; for one that Discord calls sent
const OVER = new Set(["CANCELED", "CANCELLED", "REMOVED_FROM_MSG_DRAFT"]);   // Discord's words for an upload (CloudUpload)
function drop(file) {
    const p = passes.get(file);
    if (!p) return;
    passes.delete(file);
    p.message.files.delete(file);
    try { p.end(); } catch (e) { /* it only reads its own name */ }
}
// The pass of a message with these files, in this chat. Gives the message: endPass(message) ends it.
export function pass(files, channel) {
    const message = { channel, files: new Set(), places: new Set(), until: Date.now() + LONGEST };
    for (const file of files) {
        drop(file);
        if (places.has(file.uploadedFilename)) continue;   // there already
        const mine = { read: 0, message, end() { } };
        let name = file.filename;
        try {
            Object.defineProperty(file, "filename", {
                configurable: true, enumerable: true,
                get() {
                    const turn = ++mine.read;
                    let left = MOMENT;
                    const wait = () => { if (left--) Promise.resolve().then(wait); else if (mine.read === turn) mine.read = 0; };
                    wait();
                    return name;
                },
                set(next) { name = next; },
            });
            mine.end = () => { Object.defineProperty(file, "filename", { configurable: true, enumerable: true, writable: true, value: name }); };
            passes.set(file, mine);
            message.files.add(file);
        } catch (e) { /* asked about once more */ }
    }
    return message;
}
// Ends the pass of one message, or of all.
export function endPass(message) {
    for (const file of message ? [...message.files] : [...passes.keys()]) drop(file);
}
// Discord calls it sent, though it may still be uploading.
export const almostOver = message => { message.until = Math.min(message.until, Date.now() + AFTER); };
// These are sent anew, which is another message.
export const sendAnew = files => { for (const f of files) drop(f); };
// Whether a request for places in this chat is only for files with a pass. That is used up with it. takePass says for
// which message. Both throw when the request can't be read, which is no pass.
export const hasPass = (body, channel) => !!takePass(body, channel);
export function takePass(body, channel) {
    if (!passes.size) return undefined;
    const files = (typeof body === "string" ? JSON.parse(body) : body).files, found = new Set();
    if (!Array.isArray(files) || !files.length) return undefined;
    // Which were read, before this looks at them itself.
    const read = [...passes].filter(([file, p]) => p.read && p.message.channel === channel && p.message.until > Date.now() && !OVER.has(file.status));
    let message;
    for (const f of files) {
        const size = f.file_size, one = read.find(([file, p]) => !found.has(file) && (!message || p.message === message) && file.filename === f.filename
            && (typeof size !== "number" || typeof file.currentSize !== "number" || file.currentSize === size));
        if (!one) return undefined;
        found.add(one[0]);
        message = one[1].message;
    }
    for (const file of found) drop(file);
    return message;
}
// A request that uses these places sends the message they were for, so its pass is over.
const waiting = new Set();   // messages with a pass that have a place already
function sentWith(used) { for (const m of [...waiting]) if (used.some(p => m.places.has(p))) { endPass(m); waiting.delete(m); } }

// Whether all of these are uploaded already, so what happens to their names is settled.
export const areUploaded = files => files.length > 0 && files.every(f => places.has(f.uploadedFilename));

// An upload as it went out, and Discord's answer to it. The place itself says best which file it
// is for: it ends with the name. Else its id does, if no other has it. A place that could be for several files belongs to
// none, and what uses it is held later.
const alike = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// message: whose pass it had, if it had one.
export function uploaded(body, answer, message) {
    const files = body && (typeof body === "string" ? JSON.parse(body) : body).files, given = answer && answer.attachments;
    if (!Array.isArray(files) || !Array.isArray(given)) return;
    given.forEach(place => {
        if (!place || typeof place.upload_filename !== "string") return;
        const end = alike(place.upload_filename.split("/").pop());
        const known = files.filter(f => f && typeof f.filename === "string");
        const byName = known.filter(f => alike(f.filename) === end), one = given.filter(p => p && p.id === place.id).length === 1;
        const byId = known.filter(f => one && place.id !== undefined && String(f.id) === String(place.id));
        const file = byName.length && byName.every(f => f.filename === byName[0].filename) ? byName[0] : byId.length === 1 ? byId[0] : known.length === 1 ? known[0] : undefined;
        if (message) { message.places.add(place.upload_filename); waiting.add(message); }
        if (!file) return;
        places.set(place.upload_filename, file.filename);
        if (places.size > LIMIT) places.delete(places.keys().next().value);
    });
}

// ---- the last look at a request ---------------------------------------------------------------------------------------
const isObject = v => !!v && typeof v === "object";
const kind = v => Object.prototype.toString.call(v).slice(8, -1);
// Ids of what is at Discord already. Only an edit names such files; a new one anywhere else has a place.
const isOld = a => a.uploaded_filename === undefined && /^\d{15,}$/.test(String(a.id));
// What the user writes. It can look like a request, and is none.
const WRITTEN = new Set(["content", "value", "name", "text", "topic", "title", "description", "label", "placeholder", "query", "reason", "nonce", "custom_id", "bio"]);
// What HTTPUtils takes beside the files and the body. Nothing of it is sent, or it is no place for a file.
const BESIDE = new Set(["url", "query", "headers", "timeout", "retries", "backoff", "signal", "body", "attachments", "fields"]);

function textOf(bytes) {
    const b = kind(bytes) === "ArrayBuffer" ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let text = "";
    for (let i = 0; i < b.length; i += 4096) text += String.fromCharCode.apply(null, b.subarray(i, i + 4096));
    try { return decodeURIComponent(escape(text)); } catch (e) { return text; }
}

// Everything that a request carries, as { body, files, unknown }. body has the right name for every file, and is the same
// object when nothing was wrong. unknown: there is a file that never had a name from the plugins, or something that can't
// be read to its end, so nobody knows whether there is one. edit: the request may name files that are at Discord.
// asks: it asks for places, so its body is looked at elsewhere, and this is only about what is beside it.
export function settle(options, { edit = false, asks = false } = {}) {
    const state = { files: 0, unknown: false, unread: false, names: new Set(), links: [], places: [] };
    const inside = [];   // where this is now, to notice a circle
    // key: the name it has where it stands.
    function look(v, key) {
        if (typeof v === "string") {
            const link = /^attachment:\/\/(.*)$/.exec(v);
            if (link) state.links.push(link[1]);
            if (WRITTEN.has(key)) return v;
            const text = v.replace(/^[\ufeff\s]+/, "");
            if (!/^[[{"]/.test(text)) return v;
            let data;
            try { data = JSON.parse(text); } catch (e) {
                if (/file_?name|attachments/i.test(text)) state.unread = true;
                return v;
            }
            const right = look(data, key);
            return right === data ? v : JSON.stringify(right);
        }
        if (!isObject(v)) return v;
        const what = kind(v);
        if (what === "String") return look(String(v), key);
        if (what === "Number" || what === "Boolean" || what === "Date") return v;
        if (what === "ArrayBuffer" || ArrayBuffer.isView(v)) {
            // Only JSON can be read; other bytes could be anything. Nothing is put back into them.
            const text = textOf(v), start = text.replace(/^[\ufeff\s]+/, "");
            if (!/^[[{"]/.test(start) || look(text, "") !== text) state.unread = true;
            return v;
        }
        if (what !== "Object" && what !== "Array" || typeof v.append === "function" && !Array.isArray(v._parts)) {
            state.unread = true;   // a Blob, a Map, a form of the system's
            return v;
        }
        if (inside.includes(v)) { state.unread = true; return v; }
        inside.push(v);
        try {
            if (Array.isArray(v._parts)) return form(v);
            if (typeof v.toJSON === "function") {
                const data = v.toJSON(key), right = look(data, key);
                return right === data ? v : right;
            }
            if (typeof v.uploaded_filename === "string" || typeof v.filename === "string") return file(v);
            let copy = v;
            for (const k of Object.keys(v)) {
                const now = v[k], right = look(now, Array.isArray(v) ? key : k);
                if (right !== now) { if (copy === v) copy = Array.isArray(v) ? v.slice() : Object.assign({}, v); copy[k] = right; }
            }
            return copy;
        } finally { inside.pop(); }
    }
    function file(v) {
        if (edit && isOld(v)) { state.names.add(v.filename); return v; }
        state.files++;
        const place = v.uploaded_filename, name = places.get(place);
        if (name === undefined) { state.unknown = true; return v; }
        state.places.push(place);
        if (typeof v.filename !== "string") { state.names.add(name); return v; }   // Discord goes by the place, so does this
        const right = markOf(v.filename || name) + unmarked(name);
        state.names.add(right);
        return v.filename === right ? v : Object.assign({}, v, { filename: right });
    }
    // A form, as React Native sends them: a list of [name, value], and a file in it is { uri, name, type }. A file goes by
    // itself there, with a name that nobody gave it. A text in it is only right as it is.
    function form(v) {
        for (const part of v._parts) {
            const [name, value] = Array.isArray(part) ? part : [];
            if (isObject(value) && kind(value) !== "String") state.unknown = true;
            else if (look(value, `${name}`) !== value) state.unknown = true;
        }
        return v;
    }
    let body = options.body;
    if (!asks) body = look(body, "");
    // Files that go beside the body are sent as a form, by their own names.
    const { attachments, fields } = options;
    if (Array.isArray(attachments) ? attachments.length : attachments) state.unknown = true;
    if (Array.isArray(fields)) for (const f of fields) { if (!isObject(f) || look(f.value, `${f.name}`) !== f.value) state.unknown = true; } else if (fields) state.unread = true;
    // Something else beside them, which we don't know. It only counts when there is a file in it.
    const unread = state.unread;
    for (const k of Object.keys(options)) if (!BESIDE.has(k) && isObject(options[k])) { const { files } = state; look(options[k], k); if (state.files > files) state.unknown = true; }
    state.unread = unread;
    if (state.links.some(name => !state.names.has(name))) state.unknown = true;
    if (!asks) sentWith(state.places);
    return { body, files: state.files, unknown: state.unknown || state.unread };
}
