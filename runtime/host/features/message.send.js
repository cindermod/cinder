// A message the user sends or edits goes through the plugins before Discord gets it.
//
// The client calls message({ kind, channelId, messageId?, body }) and gets one of:
//   {}                  leave it as it is
//   { body }            send this instead
//   { cancel: true }    a plugin doesn't want it sent. That is final: the client must not send it.
//   { pending: id }     a plugin is still working. The client gets answer(id, one of the above) once.
// Only a failure of Cinder's own (an exception, a timeout, no answer) means: send the original.
const ROUTES = {
    send: { route: "POST /channels/:id/messages", path: m => `/channels/${m.channelId}/messages` },
    edit: { route: "PATCH /channels/:id/messages/:id", path: m => `/channels/${m.channelId}/messages/${m.messageId}` },
};

// What __cinder.http answers: "" (unchanged), "CANCEL", {"pending": n}, or the new body.
function read(text) {
    if (!text) return {};
    if (text === "CANCEL") return { cancel: true };
    const value = JSON.parse(text);
    return typeof value?.pending === "number" && Object.keys(value).length === 1 ? { pending: value.pending } : { body: value };
}

export default host => ({
    from: {
        message(m, session) {
            const kind = ROUTES[m.kind];
            const out = read(host.cinder("http", `req:${kind.route}`, kind.path(m), 0, JSON.stringify(m.body)));
            if (out.pending !== undefined) host.later(out.pending, session, read);
            return out;
        },
    },
});
