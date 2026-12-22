// A message the user sends or edits goes through the plugins before Discord gets it.
//
// The client calls message({ kind, channelId, messageId?, body }) and gets one of:
//   {}                  leave it as it is. saw: [names] of the protecting plugins that have seen it (lib/http.js)
//   { body }            send this instead
//   { cancel: true }    a plugin doesn't want it sent. That is final: the client must not send it. With failed: name,
//                       that plugin protects something in it and failed; a client that said asks: true asks the user.
//   { pending: id }     a plugin is still working. The client gets answer(id, one of the above) once.
// Only a failure of Cinder's own (an exception, a timeout, no answer) means: send the original. But not
// while the client was told guarded(true): then a plugin that is on protects something in messages, and
// without an answer the message stays in the box, as if it had been cancelled. The client hears guarded(true
// or false) once it is connected and after each change. Before that it has to find out itself: a plugin
// that is on but hasn't started counts as one that gave no answer (guards in build.mjs). When the runtime
// fails altogether, only the saved settings are right: a message held for a plugin must go out once it is off.
//
// Nothing of a message comes here while nobody wants to see it: the client also hears listening([kinds]), "send"
// and "edit", and only asks about those. While no plugin that is on reads messages (host.contents), it gives the body
// without what the user wrote and without the names of files ({ bare: true }), and takes only the other fields back.
// The names that the files were uploaded under go out all the same (react-native/lib/filenames.js).
import { guardBodies, problem } from "./lib/checks.js";
import { failed, read, seen } from "./lib/http.js";
import { forget, message as names } from "./lib/names.js";

const ROUTES = {
    send: { route: "POST /channels/:id/messages", path: m => `/channels/${m.channelId}/messages` },
    edit: { route: "PATCH /channels/:id/messages/:id", path: m => `/channels/${m.channelId}/messages/${m.messageId}` },
};

const same = (a, b) => [a, b].every(o => Object.keys(o).every(k => JSON.stringify(a[k]) === JSON.stringify(b[k])));

export default host => {
    // The two clients of an app can both see one message: Discord's React Native client may send
    // through Phoenix. What the plugins made for one is left alone when it comes from the other.
    // Only numbers made from the last 500 texts are kept.
    const made = new Map();   // number -> session
    // Without the space around a text: Phoenix cuts it off.
    const print = (channelId, text) => {
        let a = 0xdeadbeef, b = 0x41c6ce57;
        for (const c of `${channelId}\n${text.trim()}`) { const n = c.codePointAt(0); a = Math.imul(a ^ n, 2654435761); b = Math.imul(b ^ n, 1597334677); }
        return (b >>> 0) * 2097152 + (a >>> 11);
    };

    // The answer for a message m. What Discord wouldn't take is left out already, plugin by plugin (lib/checks.js).
    function check(m, out, session) {
        if (out.cancel) { host.report("cancelled"); return { ...out, ...failed() }; }
        if (m.body.bare) {
            if (out.body) { delete out.body.content; delete out.body.attachments; }
            if (!out.body || same(out.body, m.body)) { host.report("same"); return {}; }
            host.report("changed");
            return out;
        }
        if (m.body.attachments) out = { body: { ...out.body ?? m.body, attachments: names(m.channelId, m.body.attachments, (out.body ?? m.body).attachments, seen({}).saw) } };
        // The runtime gives a new body also when nothing in it changed.
        if (!out.body || same(out.body, m.body)) { host.report("same"); return seen({}); }
        // Only by a fault of ours. Then nobody knows any more what a plugin protected.
        const why = problem(`req:${ROUTES[m.kind].route}`, JSON.stringify(m.body), JSON.stringify(out.body));
        if (why) { host.report(why); return isGuarded() ? { cancel: true } : {}; }
        const { content } = out.body, before = m.body.content;
        if (content !== before) {
            made.set(print(m.channelId, content), session);
            if (made.size > 500) made.delete(made.keys().next().value);
        }
        host.report("changed");
        return seen(out);
    }

    // Whether a plugin that is on protects something in messages (definePlugin({ protects })).
    const isGuarded = () => { const C = globalThis.__cinder; return (C?.plugins ?? []).some(p => p.started && C.protects?.(p.name) &&
        (p.onBeforeMessageSend || p.onBeforeMessageEdit || Object.values(ROUTES).some(r => p.httpRequest?.[r.route]))); };
    let told, heard, watching;
    function tell() {
        const cinder = globalThis.__cinder;
        if (cinder && watching !== cinder) {
            watching = cinder;
            cinder.pluginHooks.add({ start: tell, stop() { forget(); tell(); } });
            cinder.sendingChanged = tell;
        }
        if (host.state() !== "yes") return;
        const now = isGuarded();
        if (now !== told) host.send("guarded", told = now);
        const kinds = Object.keys(ROUTES).filter(k => cinder?.sendingWanted?.(k)), text = kinds.join();
        if (text !== heard) { heard = text; host.send("listening", kinds); }
    }

    return {
        connected: tell,
        disconnected() { told = heard = undefined; },
        from: {
            message(m) {
                const session = host.asking;
                // The user's own switch, for messages as a whole.
                // Only the names stay those of the uploads.
                if (globalThis.__native.settingGet("Cinder", "changeMessages") === "false") { host.report("off"); return check(m, {}, session); }
                const by = m.body.bare ? undefined : made.get(print(m.channelId, m.body.content));
                // Only the text was made for the other client. Its files are asked about: they may be new, and when
                // Discord has restarted its engine, the same text can be typed again.
                const again = by !== undefined && by !== session;
                if (again && !m.body.attachments) return {};
                const kind = ROUTES[m.kind], asked = again ? { ...m.body, content: "" } : m.body;
                const own = out => !again || out.cancel ? out : { body: { ...m.body, attachments: out.body?.attachments ?? m.body.attachments } };
                guardBodies(host);
                // asks: this client asks the user when a protecting plugin fails.
                const C = globalThis.__cinder;
                C.quiet?.(m.asks);
                let out;
                try { out = read(host.cinder("http", `req:${kind.route}`, kind.path(m), 0, JSON.stringify(asked))); } finally { C.quiet?.(false); }
                if (out.pending === undefined) return check(m, own(out), session);
                host.later(out.pending, text => check(m, own(read(text)), session));
                return out;
            },
        },
    };
};
