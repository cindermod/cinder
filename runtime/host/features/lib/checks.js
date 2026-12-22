// What Discord would refuse, or what would lose a file, in a message, an edit or an upload that plugins changed.
// The runtime asks after each plugin (cinder.js, checkBody). A change that can't be sent counts for nothing: it goes
// on with what the plugins before made of it, never with the original. When it was made by a plugin that protects
// something, nothing is sent.
//   problem(key, first, now) -> "" or a fixed word. first: the body as Discord made it; both are JSON text
const SEND = "req:POST /channels/:id/messages", EDIT = "req:PATCH /channels/:id/messages/:id";
export const UPLOAD = "POST /channels/:id/attachments";
// Discord's limit for an account, or for one with Nitro. Discord has checked what the user typed, not
// what the plugins made of it. A longer original shows that the account has the higher one.
const LIMIT = 2000, NITRO_LIMIT = 4000;

// The same files under the same numbers, each with a name. A plugin may only rename them.
const sameFiles = (before = [], now = []) => Array.isArray(now) && now.length === before.length && before.every((f, i) => now[i] && now[i].id === f.id && (typeof now[i].filename === "string" && !!now[i].filename.trim() || now[i].filename === f.filename));

export function problem(key, first, text) {
    if (key !== SEND && key !== EDIT && key !== `req:${UPLOAD}`) return "";
    const before = JSON.parse(first), now = JSON.parse(text);
    if (!now || typeof now !== "object" || Array.isArray(now)) return "plugin";
    if (key === `req:${UPLOAD}`) return sameFiles(before.files, now.files) ? "" : "files";
    if (typeof before.content === "string") {
        if (typeof now.content !== "string") return "plugin";
        if (!now.content.trim() && before.content.trim()) return "empty";
        if (now.content.length > (before.content.length > LIMIT ? NITRO_LIMIT : LIMIT)) return "too-long";
    }
    return sameFiles(before.attachments, now.attachments) ? "" : "files";
}
// Every feature that hands bodies to the runtime calls this first.
export function guardBodies(host) {
    const cinder = globalThis.__cinder;
    if (cinder) cinder.checkBody = (key, first, text) => {
        const why = problem(key, first, text);
        if (why) host.report(why);
        return why;
    };
}
