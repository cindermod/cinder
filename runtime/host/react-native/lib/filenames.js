// The names of files, from the upload to the message.
//
// Discord names a file three times: in its own object, when it asks for a place to upload it, and in the request that
// sends it. It may set the first again after the plugins (it does, while uploading), and not every way of sending a file
// goes through the plugins. What counts is what they made of the name in the upload. The place that Discord gives for it
// comes back in every request that uses the file, so there each file gets exactly that name, whatever is sent.
import { endingOf } from "../../../js/cinder/fileTypes.js";

const LIMIT = 300;
const places = new Map();   // the place of an upload -> the name it was uploaded under
const renamed = new Set();  // those of them where that isn't the name Discord had
const made = new Set();     // the names that plugins gave to Discord's own objects, without their endings
const storage = new Set();  // where Discord said that those files themselves go: addresses without their query

const ending = name => endingOf(unmarked(name));

const base = name => name.slice(0, name.length - ending(name).length);
// Discord hides a picture until it is tapped when its name starts with this. That mark is the user's, and stays whatever
// name the file gets: without it, everybody would see what was hidden.
const SPOILER = "SPOILER_";
const markOf = name => name.startsWith(SPOILER) ? SPOILER : "";
const unmarked = name => name.slice(markOf(name).length);

// A value of Discord's own object, wherever it keeps it: a value, or a getter and a setter, its own or its class's.
// read and write reach what is there, so what Discord does inside goes on as before. cover(get, set) puts something in
// front of it for a while, and restore() takes that away again, with the value as it is then. there: it has one at all.
function slotOf(file, key) {
    const own = Object.getOwnPropertyDescriptor(file, key);
    let from = own;
    for (let p = Object.getPrototypeOf(file); !from && p; p = Object.getPrototypeOf(p)) from = Object.getOwnPropertyDescriptor(p, key);
    const theirs = !!from && !!(from.get || from.set);
    let value = from && !theirs ? from.value : undefined;
    return {
        there: !!from,
        read: () => theirs ? from.get && from.get.call(file) : value,
        write(next) { if (!theirs) value = next; else if (from.set) from.set.call(file, next); },
        cover(get, set) { Object.defineProperty(file, key, { configurable: true, enumerable: own ? own.enumerable : !theirs, get, set }); },
        restore() {
            if (own) Object.defineProperty(file, key, theirs ? own : Object.assign({}, own, { value }));
            else if (theirs) delete file[key];
            else Object.defineProperty(file, key, { configurable: true, enumerable: true, writable: true, value });
        },
    };
}

// What a plugin named a file stays in Discord's own object, so the user sees it. Only the ending follows, when Discord
// converts a picture or a video, and the mark of a spoiler, when the user sets it or takes it away.
// The mark goes only when it is certain that the user means that: the name is the file's own or the made-up one, without
// the mark and with nothing else changed, and Discord isn't uploading it yet. A lost mark would show the picture to all.
export function rename(file, name) {
    const at = slotOf(file, "filename"), device = at.read();
    let now = markOf(device) + unmarked(name);
    if (unmarked(name) !== unmarked(device)) made.add(base(unmarked(name)));
    const begun = () => typeof file.status === "string" && file.status !== "NOT_STARTED";
    at.cover(() => now, next => {
        if (typeof next !== "string") return;
        const mine = unmarked(now), bare = unmarked(next), same = bare === mine || bare === unmarked(device);
        if (same) now = (markOf(next) || (begun() ? markOf(now) : "")) + mine;
        else now = (markOf(next) || markOf(now)) + (ending(next) ? base(mine) + ending(next) : mine);
        at.write(now);
    });
    at.write(now);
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
// A cancelled one is over for good, also if Discord uses the same object once more.
//
// When Discord has renamed what message.send needs, files that are sent together are noted in the same way, without
// anything being allowed yet: so there is one question about them.
const passes = new Map();   // file -> { read, message, end }
let count = 0;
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
export const pass = (files, channel) => together(files, channel, true);
export function together(files, channel, allowed = false) {
    const message = { number: ++count, allowed, channel, files: new Set(), places: new Set(), until: Date.now() + LONGEST };
    for (const file of files) {
        drop(file);
        if (places.has(file.uploadedFilename)) continue;   // there already
        const mine = { read: 0, message, end() { } };
        try {
            const at = slotOf(file, "filename"), status = slotOf(file, "status");
            at.cover(() => {
                const turn = ++mine.read;
                let left = MOMENT;
                const wait = () => { if (left--) Promise.resolve().then(wait); else if (mine.read === turn) mine.read = 0; };
                wait();
                return at.read();
            }, at.write);
            mine.end = at.restore;
            passes.set(file, mine);
            message.files.add(file);
            if (!status.there) continue;
            status.cover(status.read, next => { status.write(next); if (OVER.has(next)) drop(file); });
            mine.end = () => { at.restore(); status.restore(); };
        } catch (e) { /* asked about once more */ }
    }
    return message;
}
// Ends the pass of one message, or of all.
export function endPass(message) {
    for (const file of message ? [...message.files] : [...passes.keys()]) drop(file);
}
// Discord calls it sent, though it may still be uploading.
const almostOver = message => { message.until = Math.min(message.until, Date.now() + AFTER); };
// sent: what Discord's function for a message gave.
export function follow(message, sent) {
    if (sent && typeof sent.then === "function") sent.then(() => almostOver(message), () => endPass(message));
}
// These are sent anew, which is another message.
export const sendAnew = files => { for (const f of files) drop(f); };
// Every size that the object says it has, whatever it calls it. Discord's own word is currentSize.
function sizesOf(file) {
    if (typeof file.currentSize === "number") return [file.currentSize];
    const { item } = file;
    return [file, item, file.file, item && item.file].filter(isObject).flatMap(o => Object.keys(o).filter(k => /size/i.test(k) && typeof o[k] === "number").map(k => o[k]));
}
// Whether a request for places in this chat is only for files with a pass. That is used up with it. takeFiles gives the
// message they belong to, also when nothing is allowed for it. Both throw when the request can't be read.
export const hasPass = (body, channel) => (takeFiles(body, channel) || {}).allowed === true;
export function takeFiles(body, channel) {
    if (!passes.size) return undefined;
    const files = (typeof body === "string" ? JSON.parse(body) : body).files, found = new Set();
    if (!Array.isArray(files) || !files.length) return undefined;
    // Which were read, before this looks at them itself.
    const read = [...passes].filter(([, p]) => p.read && p.message.channel === channel && p.message.until > Date.now());
    for (const file of [...passes.keys()]) if (OVER.has(file.status)) drop(file);
    let message;
    for (const f of files) {
        // An object that says nothing about its size is only known by its chat. Without that either, it could be any.
        const fits = file => { if (typeof f.file_size !== "number") return true; const sizes = sizesOf(file); return sizes.length ? sizes.includes(f.file_size) : channel !== undefined; };
        const one = read.find(([file, p]) => !found.has(file) && passes.has(file) && (!message || p.message === message) && file.filename === f.filename && fits(file));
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

// Whether a file was uploaded under another name since the start. Then the requests that use it say the same, also once
// nothing protects names any more.
export const anyRenamed = () => renamed.size > 0;

// Whether all of these are uploaded already, so what happens to their names is settled.
export const areUploaded = files => files.length > 0 && files.every(f => places.has(f.uploadedFilename));

// An upload as it went out, and Discord's answer to it. The place itself says best which file it
// is for: it ends with the name. Else its id does, if no other has it. A place that could be for several files belongs to
// none, and what uses it is held later.
const alike = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const bare = url => url.split(/[?#]/)[0];
// Whether this is where a file itself goes, by an address that Discord gave for one that has its name. What is sent there
// is the file. (Discord may do that with the system's own functions instead. Those are never seen here.)
export const isStorage = url => storage.has(bare(url));
// message: whose pass it had, if it had one. own: the request as Discord made it.
export function uploaded(body, answer, message, own) {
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
        const was = isObject(own) && Array.isArray(own.files) && own.files[files.indexOf(file)];
        // The request had the made-up name from the start when the plugins named the object before.
        if (was && was.filename !== file.filename || made.has(base(unmarked(file.filename)))) renamed.add(place.upload_filename);
        for (const all of [places, renamed, made]) if (all.size > LIMIT) all.delete(all.keys().next().value);
        if (typeof place.upload_url === "string") storage.add(bare(place.upload_url));
        if (storage.size > LIMIT) storage.delete(storage.keys().next().value);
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

// Where each value of a JSON text stands in it: object or list -> Map(key -> [from, to]). undefined when an object has a key
// twice. data is what JSON.parse made of the text, so it is right.
function spansOf(text, data) {
    const spans = new Map();
    let i = 0, twice = false;
    const space = () => { while (/\s/.test(text[i])) i++; };
    const string = () => { const from = i++; while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1; return text.slice(from, ++i); };
    (function value(v) {
        space();
        const open = text[i];
        if (open === '"') { string(); return; }
        if (open !== "{" && open !== "[") { while (i < text.length && !/[\s,\]}]/.test(text[i])) i++; return; }
        const own = new Map();
        if (isObject(v)) spans.set(v, own);
        i++;
        space();
        if (text[i] === "}" || text[i] === "]") { i++; return; }
        for (let n = 0; ; n++) {
            space();
            let key = String(n);
            if (open === "{") { key = JSON.parse(string()); space(); i++; }
            space();
            if (own.has(key)) twice = true;
            const from = i;
            value(v === undefined || v === null ? undefined : v[key]);
            own.set(key, [from, i]);
            space();
            if (text[i++] !== ",") return;
        }
    })(data);
    return twice ? undefined : spans;
}

// The names that files had before the plugins gave them others, for a look at what goes with them.
export function hiddenNames(before, after) {
    const out = [], old = isObject(before) && Array.isArray(before.files) ? before.files : [], now = isObject(after) && Array.isArray(after.files) ? after.files : [];
    old.forEach((f, i) => {
        const was = f && f.filename;
        if (typeof was !== "string" || now[i] && now[i].filename === was) return;
        const full = unmarked(was), own = base(full);
        // An ordinary one, such as "image", also stands in what is no name ("image/png"): then only the whole of it counts.
        if (full) out.push(own.length > 7 ? own : full);
    });
    return out;
}

// Everything that a request carries, as { body, files, unknown }. body has the right name for every file, and is the same
// object when nothing was wrong. unknown: there is a file that never had a name from the plugins, or something that can't
// be read to its end, so nobody knows whether there is one. The look ends there.
//   edit     the request may name files that are at Discord
//   asks     it asks for places: the names in its list of files are the plugins' answer, and nothing else may be one.
//            hidden: the names that they replaced
//   given    nothing protects names now: files that were uploaded under another name get it, everything else stays as it
//            is, and nothing is unknown
// Each object is looked at once, however often it is in there: this runs for every request.
export function settle(options, { edit = false, asks = false, hidden = [], given = false } = {}) {
    const END = {}, state = { files: 0, names: new Set(), links: [], places: [], text: undefined };
    const inside = new Set();            // where this is now, to notice a circle
    const done = [new Map(), new Map()]; // object -> what came of it. In the second: lists of what the user writes
    let beside = false, mine = new Set();
    const end = () => { if (!given) throw END; };
    // Beside the body only a file counts. What can't be read there is no part of what is sent, as far as we know.
    const unread = v => { if (!beside) end(); return v; };
    // key: the name it has where it stands.
    function look(v, key) {
        if (typeof v === "string") {
            for (const name of hidden) if (v.includes(name)) end();
            const link = /^attachment:\/\/(.*)$/.exec(v);
            if (link) state.links.push(link[1]);
            if (WRITTEN.has(key)) return v;
            const text = v.replace(/^[\ufeff\s]+/, "");
            if (!/^[[{"]/.test(text)) return v;
            let data;
            try { data = JSON.parse(text); } catch (e) { return /file_?name|attachments/i.test(text) ? unread(v) : v; }
            const start = v.length - text.length, spans = spansOf(text, data), before = state.text;
            // The same key twice: only the last was looked at, and the first one is sent as well.
            if (!spans) return unread(v);
            state.text = { spans, edits: [] };
            try {
                const right = look(data, key), { edits } = state.text;
                if (right === data) return v;
                // Only what is another now is written anew. Large numbers would change if all of it was.
                let out = text;
                for (const [from, to, now] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, from) + JSON.stringify(now) + out.slice(to);
                return v.slice(0, start) + out;
            } finally { state.text = before; }
        }
        if (!isObject(v)) return v;
        const known = done[Array.isArray(v) && WRITTEN.has(key) ? 1 : 0];
        if (known.has(v)) return known.get(v);
        if (inside.has(v)) return unread(v);
        inside.add(v);
        const right = lookInto(v, key);
        inside.delete(v);
        known.set(v, right);
        return right;
    }
    function lookInto(v, key) {
        const what = kind(v);
        if (what === "String") return look(String(v), key);
        if (what === "Number" || what === "Boolean" || what === "Date") return v;
        if (what === "ArrayBuffer" || ArrayBuffer.isView(v)) {
            // Only JSON can be read; other bytes could be anything. Nothing is put back into them.
            const text = textOf(v), start = text.replace(/^[\ufeff\s]+/, "");
            return !/^[[{"]/.test(start) || look(text, "") !== text ? unread(v) : v;
        }
        // A Blob, a Map, a form of the system's
        if (what !== "Object" && what !== "Array" || typeof v.append === "function" && !Array.isArray(v._parts)) return unread(v);
        if (Array.isArray(v._parts)) return form(v);
        if (typeof v.toJSON === "function") {
            const data = v.toJSON(key), right = look(data, key);
            return right === data ? v : right;
        }
        let copy = v;
        const set = (k, now) => { if (typeof v[k] === "string") change(v, k, now); if (copy === v) copy = Array.isArray(v) ? v.slice() : Object.assign({}, v); copy[k] = now; };
        const isFile = !mine.has(v) && (typeof v.uploaded_filename === "string" || typeof v.filename === "string");
        if (isFile) {
            const name = file(v);
            if (name !== v.filename) set("filename", name);
        }
        for (const k of Object.keys(v)) {
            if (k === "filename" && (isFile || mine.has(v)) && typeof v[k] === "string") continue;
            const now = v[k], right = look(now, Array.isArray(v) ? key : k);
            if (right !== now) set(k, right);
        }
        return copy;
    }
    // Inside a text: where the value of this key stands in it, and what comes there.
    function change(v, key, now) {
        const at = state.text && state.text.spans.get(v), span = at && at.get(String(key));
        if (span) state.text.edits.push([...span, now]);
    }
    // The name that a file should have.
    function file(v) {
        if (edit && isOld(v)) { state.names.add(v.filename); return v.filename; }
        const name = places.get(v.uploaded_filename);
        if (given && !renamed.has(v.uploaded_filename)) return v.filename;
        if (name === undefined || asks) end();
        state.files++;
        state.places.push(v.uploaded_filename);
        if (typeof v.filename !== "string") { state.names.add(name); return undefined; }   // Discord goes by the place, so does this
        // Without the mark it was uploaded with only when it is the same name otherwise: then the user took it away.
        const right = (markOf(v.filename) || (v.filename === unmarked(name) ? "" : markOf(name))) + unmarked(name);
        state.names.add(right);
        return right;
    }
    // A form, as React Native sends them: a list of [name, value], and a file in it is { uri, name, type }. A file goes by
    // itself there, with a name that nobody gave it. A text in it is only right as it is.
    function form(v) {
        for (const part of v._parts) {
            const [name, value] = Array.isArray(part) ? part : [];
            if (isObject(value) && kind(value) !== "String" || look(value, `${name}`) !== value) end();
        }
        return v;
    }
    try {
        let { body } = options;
        if (asks) {
            const data = typeof body === "string" ? JSON.parse(body) : body;
            if (isObject(data) && Array.isArray(data.files)) mine = new Set(data.files.filter(isObject));
            look(data, "");
        } else body = look(body, "");
        // Files that go beside the body are sent as a form, by their own names.
        const { attachments, fields } = options;
        if (Array.isArray(attachments) ? attachments.length : attachments) end();
        if (Array.isArray(fields)) for (const f of fields) { if (!isObject(f) || look(f.value, `${f.name}`) !== f.value) end(); } else if (fields) end();
        // Something else beside them, which we don't know.
        const { files } = state;
        beside = true;
        for (const k of Object.keys(options)) if (!BESIDE.has(k) && isObject(options[k])) look(options[k], k);
        if (state.files > files || state.links.some(name => !state.names.has(name))) end();
        if (!asks) sentWith(state.places);
        return { body, files, unknown: false };
    } catch (e) {
        if (e !== END) throw e;
        return { body: options.body, files: 0, unknown: true };
    }
}
