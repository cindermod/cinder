// What plugins add to something Discord draws often: rows of messages, members, chats and channels.
// Drawing must never wait for a plugin. So the client draws with the last answer it has, asks for the ones
// it doesn't have in one go, and draws a row again when its answer changes. react-native/lib/drawn.js is
// the client's side; a client in another language does the same with these three messages:
//
//   From the client: rows([[key, ...question], ...], onlyWords)
//                                                     key: any text, one for each thing it draws. The same key
//                                                     with another question replaces the first. onlyWords: this
//                                                     place can't show pictures, so their labels come instead.
//                    forget([key, ...])               it isn't drawn any more
//   To the client:   answers([[key, answer], ...])    only what changed. null: nothing (any more).
//                    wanted(yes)                      whether a plugin that is on adds anything here. At first a
//                                                     client takes it that one does. After false it can forget
//                                                     all keys and do nothing until it is true again.
//
// drawn(host, answer, wanted): answer(...question) gives the answer, null for nothing, or undefined when it
// isn't known yet; that is asked again with the next change. wanted() says whether any plugin would answer.
import { inWords } from "./text.js";

const LIMIT = 1000;   // keys; the oldest go first. A client that still draws one asks again.

export function drawn(host, answer, wanted = () => true) {
    const asked = new Map();   // key -> { question, onlyWords, sent }
    let told = true;
    function tell() {
        const now = !!wanted();
        if (now !== told) host.send("wanted", told = now);
    }
    function look(keys) {
        const changed = [];
        for (const key of keys) {
            const a = asked.get(key);
            if (!a) continue;
            let now;
            try { now = a.onlyWords ? inWords(() => answer(...a.question)) : answer(...a.question); } catch (e) { host.log("error", String(e?.stack ?? e)); now = null; }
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
            rows(list, onlyWords) {
                for (const [key, ...question] of list) {
                    const before = asked.get(key);
                    asked.delete(key);   // to the end: the newest
                    asked.set(key, { question, onlyWords, sent: before ? before.sent : "null" });
                }
                look(list.map(([key]) => key));
                while (asked.size > LIMIT) asked.delete(asked.keys().next().value);
            },
            forget(keys) { for (const key of keys) asked.delete(key); },
        },
        // Something plugins show may have changed (features/redraw.js).
        again() { look([...asked.keys()]); tell(); },
        connected: tell,
        disconnected() { asked.clear(); told = true; },
    };
}
