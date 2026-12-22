// The names of files, from the upload to the message.
//
// Discord names a file three times: in its own object, when it asks for a place to upload it, and in the request that
// sends it. It may set the first again after the plugins (it does, while uploading), and not every way of sending a file
// goes through the plugins. What counts is what they made of the name in the upload. The place that Discord gives for it
// comes back in every request that uses the file, so there each file gets exactly that name, whatever is sent.
const LIMIT = 300;
const places = new Map();   // the place of an upload -> the name it was uploaded under

const ending = name => { const m = /\.[A-Za-z0-9]{1,8}$/.exec(name); return m ? m[0] : ""; };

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
// the file object, not to its name: another file can have the same, and Discord may convert this one first and name it
// anew. An upload request only has a name and a size, so the object notes when its name is read: Discord does that while
// it makes the request for this file. A request that comes in the same moment, with this name and size, is this file's.
// Nothing is ever put into the name or the request, so there is nothing that could get out: whoever else reads the name
// (Discord's uploader, its events, a draft, a label) gets the file's own. If Discord should make its requests in another
// way, no file is recognised, and the user is asked once more.
// Each counts once, for two minutes at most, and is never saved.
const passes = new Map();   // file -> { read, until, end }
const MOMENT = 5;           // steps of Discord's own code between reading the name and asking: it may await something
export function pass(files) {
    endPass();   // the one before is over
    for (const file of files) {
        if (places.has(file.uploadedFilename)) continue;   // there already
        const mine = { read: 0, until: Date.now() + 120000, end() { } };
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
        } catch (e) { /* asked about once more */ }
    }
}
export function endPass() {
    for (const { end } of passes.values()) try { end(); } catch (e) { /* it only reads its own name */ }
    passes.clear();
}
// Whether a request for places is only for files with a pass. That is used up with it. Throws when it can't be read,
// which is no pass.
export function hasPass(body) {
    if (!passes.size) return false;
    const files = (typeof body === "string" ? JSON.parse(body) : body).files, found = new Set();
    if (!Array.isArray(files) || !files.length) return false;
    // Which were read, before this looks at them itself.
    const read = [...passes].filter(([, p]) => p.read && p.until > Date.now());
    for (const f of files) {
        const size = f.file_size, one = read.find(([file]) => !found.has(file) && file.filename === f.filename
            && (typeof size !== "number" || typeof file.currentSize !== "number" || file.currentSize === size));
        if (!one) return false;
        found.add(one[0]);
    }
    for (const file of found) { passes.get(file).end(); passes.delete(file); }
    return true;
}
// Whether all of these are uploaded already, so what happens to their names is settled.
export const areUploaded = files => files.length > 0 && files.every(f => places.has(f.uploadedFilename));

// An upload as it went out, and Discord's answer to it. The place itself says best which file it
// is for: it ends with the name. Else its id does, if no other has it. A place that could be for several files belongs to
// none, and what uses it is held later.
const alike = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function uploaded(body, answer) {
    const files = body && (typeof body === "string" ? JSON.parse(body) : body).files, given = answer && answer.attachments;
    if (!Array.isArray(files) || !Array.isArray(given)) return;
    given.forEach(place => {
        if (!place || typeof place.upload_filename !== "string") return;
        const end = alike(place.upload_filename.split("/").pop());
        const known = files.filter(f => f && typeof f.filename === "string");
        const byName = known.filter(f => alike(f.filename) === end), one = given.filter(p => p && p.id === place.id).length === 1;
        const byId = known.filter(f => one && place.id !== undefined && String(f.id) === String(place.id));
        const file = byName.length && byName.every(f => f.filename === byName[0].filename) ? byName[0] : byId.length === 1 ? byId[0] : known.length === 1 ? known[0] : undefined;
        if (!file) return;
        places.set(place.upload_filename, file.filename);
        if (places.size > LIMIT) places.delete(places.keys().next().value);
    });
}

const isObject = v => !!v && typeof v === "object";
// Lists of files in a request. "files" is how an upload asks for places, and only at the address that hold() knows.
const LISTS = ["attachments", "files"];
// A form, as React Native sends them: a list of parts, and a file in it is { uri, name, type }.
const formFiles = body => Array.isArray(body._parts) && body._parts.some(p => Array.isArray(p) && isObject(p[1]) && p[1].uri !== undefined);
// Ids of what is at Discord already. A file that is new has a small number instead.
const isOld = a => /^\d{15,}$/.test(String(a.id));

// A request before it leaves: { body, files } with the right name for every file, or { unknown: true } when one of them
// never had a name from the plugins. body stays the same object when nothing is wrong.
export function settle(body) {
    if (typeof body === "string") {
        let data;
        try { data = JSON.parse(body); } catch (e) { return { body, files: 0 }; }
        const out = isObject(data) ? settle(data) : { files: 0, body: data };
        return out.unknown ? out : { files: out.files, body: out.body === data ? body : JSON.stringify(out.body) };
    }
    if (!isObject(body)) return { body, files: 0 };
    if (formFiles(body)) return { unknown: true };
    let files = 0, unknown = false;
    const look = (v, list, depth) => {
        if (!isObject(v) || depth > 8) return v;
        if (Array.isArray(v)) {
            let copy = v;
            v.forEach((x, i) => { const y = look(x, list, depth + 1); if (y !== x) { if (copy === v) copy = v.slice(); copy[i] = y; } });
            return copy;
        }
        const isNew = typeof v.uploaded_filename === "string" || list && typeof v.filename === "string" && !isOld(v);
        if (isNew) {
            files++;
            const name = places.get(v.uploaded_filename);
            if (name === undefined) { unknown = true; return v; }
            const right = markOf(typeof v.filename === "string" ? v.filename : name) + unmarked(name);
            return v.filename === right ? v : Object.assign({}, v, { filename: right });
        }
        let copy = v;
        for (const k of Object.keys(v)) {
            const y = look(v[k], LISTS.includes(k) || list && !Array.isArray(v), depth + 1);
            if (y !== v[k]) { if (copy === v) copy = Object.assign({}, v); copy[k] = y; }
        }
        return copy;
    };
    const out = look(body, false, 0);
    return unknown ? { unknown: true } : { body: out, files };
}
