// What plugins add to something Discord draws often: a row, a name, the typing text. Drawing never waits for
// a plugin. The client draws with the last answer it has, asks for all new things at once, and draws a thing
// again when its answer has changed. react-native/lib/drawn.js does the client's side.
//
//   From the client: rows([[key, ...question], ...])   key: any text, one for each thing it draws. The same key
//                                                     with another question replaces the first.
//                    forget([key, ...])               it isn't drawn any more
//   To the client:   wanted(what)                     what running plugins add: false for nothing, true, or a
//                                                     list of the kinds of question. While it is false the
//                                                     client asks nothing.
//                    answers([[key, answer], ...])    only what changed. null: nothing (any more).
//
// drawn(host, answer, wanted): answer(...question) gives the answer, null for nothing, or undefined when it
// isn't known yet; that is asked again with the next change. wanted(plugins): what to tell the client, from the
// plugins that run. Leave it out if that can't be said.
const LIMIT = 1000;   // keys; the oldest go first. A client that still draws one asks again.

export function drawn(host, answer, wanted = () => true) {
    const asked = new Map();   // key -> { question, sent }
    let told;
    function tellWanted() {
        const now = wanted(globalThis.__cinder.plugins.filter(p => p.started));
        const text = JSON.stringify(now);
        if (text === told) return;
        // The client has forgotten everything when nothing was wanted, so nothing counts as sent.
        if (!now || !told || told === "false") asked.clear();
        told = text;
        host.send("wanted", now);
    }
    function look(keys) {
        const changed = [];
        for (const key of keys) {
            const a = asked.get(key);
            if (!a) continue;
            let now;
            try { now = answer(...a.question); } catch (e) { host.log("error", String(e?.stack ?? e)); now = null; }
            if (now === undefined) continue;
            const text = JSON.stringify(now);
            if (text === a.sent) continue;
            a.sent = text;
            changed.push([key, now]);
        }
        if (changed.length) host.send("answers", changed);
    }
    return {
        from: {
            rows(list) {
                for (const [key, ...question] of list) {
                    const before = asked.get(key);
                    asked.delete(key);   // to the end: the newest
                    asked.set(key, { question, sent: before ? before.sent : "null" });
                }
                look(list.map(([key]) => key));
                while (asked.size > LIMIT) asked.delete(asked.keys().next().value);
            },
            forget(keys) { for (const key of keys) asked.delete(key); },
        },
        // Something plugins show may have changed (features/redraw.js).
        again() { tellWanted(); look([...asked.keys()]); },
        connected() { told = undefined; tellWanted(); },
        disconnected() { asked.clear(); },
    };
}
