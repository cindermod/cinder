// A file is named twice: when Discord asks for a place to upload it (http.request), and in the message that sends it
// (message.send). Whichever comes first and whatever else goes wrong, both get the same name.
const LIMIT = 200;
const uploaded = new Map();   // "channel/name" -> { name: the one it was uploaded under instead, used: a message had it }
const given = new Set();      // "channel/name": names that a message has already, for an upload that comes after it
// Nothing is taken out after its use: a message that was held or an upload that failed comes again. The next upload
// of a file with the same name writes over it. Those that nobody is asked about call kept() or forget().
const channelOf = path => path.split("/")[2];
function put(all, ...entry) {
    if (all instanceof Map) all.set(...entry); else all.add(...entry);
    if (all.size > LIMIT) all.delete(all.keys().next().value);
}

// An upload that keeps its names, because message changes are off.
export function kept(path, body) {
    for (const f of Array.isArray(body?.files) ? body.files : []) uploaded.delete(`${channelOf(path)}/${f?.filename}`);
}
// A plugin was switched off: uploads may go out without a word to the runtime from now on.
export function forget() {
    for (const [key, { used }] of uploaded) if (used) uploaded.delete(key);
}
// Files that were uploaded under another name, and whose message is still to come: [channel, name, the other name].
export const waiting = () => [...uploaded].filter(([key, u]) => !u.used && !key.endsWith(`/${u.name}`)).map(([key, u]) => { const at = key.indexOf("/"); return [key.slice(0, at), key.slice(at + 1), u.name]; });
// The files of an upload that still need a name. named(answer) keeps what they got.
export function upload(path, body) {
    const channel = channelOf(path), files = Array.isArray(body?.files) ? body.files : [];
    const open = files.filter(f => !given.has(`${channel}/${f?.filename}`));
    return {
        // undefined: a message has named all of them
        body: open.length || !files.length ? { ...body, files: open } : undefined,
        named(answer) {
            const now = Array.isArray(answer?.files) ? answer.files : open;
            open.forEach((f, i) => { if (f?.filename) put(uploaded, `${channel}/${f.filename}`, { name: now[i]?.filename || f.filename, used: false }); });
            return { ...answer ?? body, files: files.map(f => { const at = open.indexOf(f); return at < 0 ? f : now[at] ?? f; }) };
        },
    };
}
// The files of a message, with the names they were uploaded under. before: as Discord has them.
export function message(channel, before, now) {
    if (!Array.isArray(before) || !before.length) return now;
    return before.map((f, i) => {
        const key = `${channel}/${f.filename}`, there = uploaded.get(key);
        if (there) there.used = true;
        const filename = there?.name ?? (given.has(key) ? f.filename : now?.[i]?.filename || f.filename);
        if (filename !== f.filename) put(given, `${channel}/${filename}`);
        return { ...now?.[i] ?? f, filename };
    });
}
