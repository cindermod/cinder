// Proof that a file goes out under the name the plugins gave it. Discord may set a name again after them (it did,
// while uploading: AnonymiseFileNames ran, and the message still had the real name), so the names are compared once
// more in the request itself, the last place before Discord sends it.
const LIMIT = 100;
const files = [];   // { file: Discord's upload, channel, was, now: undefined when the plugins left the name alone }

const base = name => { const dot = name.lastIndexOf("."); return dot > 0 ? name.slice(0, dot) : name; };
const plain = name => base(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// What a plugin named a file stays, whatever Discord sets later. Only the ending follows, when Discord converts a
// picture or a video.
export function rename(file, name) {
    const device = file.filename;
    let now = name;
    Object.defineProperty(file, "filename", {
        configurable: true, enumerable: true, get: () => now,
        set(next) {
            const ending = typeof next === "string" && next !== device && /\.[A-Za-z0-9]{1,8}$/.exec(next);
            if (ending) now = base(name) + ending[0];
        },
    });
}

// A file that has been through the plugins. was: its name before.
export function named(channel, file, was, now) {
    const at = files.findIndex(f => f.file === file);
    // Sent again after an error: it has the plugins' name already, and its own is still to be kept back.
    if (at >= 0) { const [old] = files.splice(at, 1); if (old.now !== undefined && was === now) { was = old.was; } }
    files.push({ file, channel, was, now: was === now ? undefined : now });
    if (files.length > LIMIT) files.shift();
}

// Where the files are in a request that sends a message.
const PLACES = { "POST /channels/:id/messages": b => b.attachments, "POST /channels/:id/threads": b => b.message && b.message.attachments };
export const sendsFiles = route => Object.prototype.hasOwnProperty.call(PLACES, route);

// Whether every file in the request has the name it should have. body: undefined when it can't be read.
export function proven(route, channel, body) {
    if (!body) return !files.some(f => f.channel === channel && f.now !== undefined);
    const sent = PLACES[route](body);
    if (!Array.isArray(sent)) return true;
    return sent.every(a => {
        // Not a new file: one that is in a message already.
        if (!a || a.uploaded_filename === undefined) return true;
        const f = files.find(f => f.file.uploadedFilename === a.uploaded_filename);
        if (!f) return false;   // nobody asked the plugins about it
        if (f.now === undefined) return true;
        // The place it was uploaded to ends with the name it was uploaded under.
        const place = plain(String(a.uploaded_filename).split("/").pop()), was = plain(f.was);
        return typeof a.filename === "string" && base(a.filename) === base(f.now) && (!was || was === plain(f.now) || place !== was);
    });
}
