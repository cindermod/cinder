// What plugins add to something Discord draws often: rows of messages, members, chats and channels.
// Drawing must never wait for a plugin. So the client draws with the last answer it has, asks for the ones
// it doesn't have in one go, and draws a row again when its answer changes. react-native/lib/drawn.js is
// the client's side; a client in another language does the same with these three messages:
//
//   From the client: rows([[key, ...question], ...])   key: any text, one for each thing it draws. The same key
//                                                     with another question replaces the first.
//                    forget([key, ...])               it isn't drawn any more
//   To the client:   answers([[key, answer], ...])    only what changed. null: nothing (any more).
//
// drawn(host, answer): answer(...question) gives the answer, null for nothing, or undefined when it isn't
// known yet; that is asked again with the next change.
const LIMIT = 1000;   // keys; the oldest go first. A client that still draws one asks again.

export function drawn(host, answer) {
    const asked = new Map();   // key -> { question, sent }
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
        again() { look([...asked.keys()]); },
        disconnected() { asked.clear(); },
    };
}
