// The names of files, from the upload to the message.
//
// Discord names a file three times: in its own object, when it asks for a place to upload it, and in the request that
// sends it. It may set the first again after the plugins (it does, while uploading), and not every way of sending a file
// goes through the plugins. What counts is what they made of the name in the upload. The place that Discord gives for it
// comes back in every request that uses the file, so there each file gets exactly that name, whatever is sent.
const LIMIT = 300;
const places = new Map();   // the place of an upload -> the name it was uploaded under

const ending = name => { const m = /\.[A-Za-z0-9]{1,8}$/.exec(name); return m ? m[0] : ""; };

// What a plugin named a file stays in Discord's own object, so the user sees it. Only the ending follows, when Discord
// converts a picture or a video.
export function rename(file, name) {
    const device = file.filename, base = name.slice(0, name.length - ending(name).length);
    let now = name;
    Object.defineProperty(file, "filename", {
        configurable: true, enumerable: true, get: () => now,
        set(next) { if (typeof next === "string" && next !== device && ending(next)) now = base + ending(next); },
    });
}

// The user wants this one message sent although its files keep their names, so their uploads may go too: each once, in this
// channel, and until the message itself has gone. Never saved, and for two minutes at most.
let passes;   // { channel, names, until }
export const pass = (channel, names) => { passes = names.length ? { channel, names: [...names], until: Date.now() + 120000 } : undefined; };
export const endPass = channel => { if (passes && passes.channel === channel) passes = undefined; };
export function mayPass(channel, names) {
    if (!passes || passes.channel !== channel || Date.now() > passes.until || !names.length) return false;
    const left = [...passes.names];
    for (const n of names) { const at = left.indexOf(n); if (at < 0) return false; left.splice(at, 1); }
    passes.names = left;
    return true;
}
// Whether all of these are uploaded already, so what happens to their names is settled.
export const areUploaded = files => files.length > 0 && files.every(f => places.has(f.uploadedFilename));

// An upload as it went out, and Discord's answer to it. The place itself says best which file it
// is for: it ends with the name. Else its id does, if no other has it. A place that could be for several files belongs to
// none, and what uses it is held later.
const alike = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function uploaded(body, answer) {
    const files = body && body.files, given = answer && answer.attachments;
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
            return v.filename === name ? v : Object.assign({}, v, { filename: name });
        }
        let copy = v;
        for (const k of Object.keys(v)) {
            const y = look(v[k], k === "attachments", depth + 1);
            if (y !== v[k]) { if (copy === v) copy = Object.assign({}, v); copy[k] = y; }
        }
        return copy;
    };
    const out = look(body, false, 0);
    return unknown ? { unknown: true } : { body: out, files };
}
