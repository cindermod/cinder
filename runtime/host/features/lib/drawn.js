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
//                    wanted(what)                     whether a plugin that is on adds anything here: true, false,
//                                                     or a list of the kinds of question (their first word) that
//                                                     one would answer. At first a client takes it that everything
//                                                     is wanted. After false it can forget all keys and do nothing
//                                                     until something is wanted again.
//
// drawn(host, answer, wanted, about): answer(...question) gives the answer, null for nothing, or undefined when it
// isn't known yet; that is asked again with the next change. wanted(plugins) says what to tell the client; plugins:
// the ones that run. about(...question) is the id of the user it is about (or a list: "typing" stands for who types), null when it is about none, and undefined when
// nobody knows: when something changes about some users, only their questions and the unknown ones are asked again.
import { inWords } from "./text.js";

const LIMIT = 1000;   // keys; the oldest go first. A client that still draws one asks again.

export function drawn(host, answer, wanted = () => true, about = () => undefined) {
    const asked = new Map();   // key -> { question, onlyWords, sent }
    let told = "true";
    function tell() {
        const now = wanted(globalThis.__cinder.plugins.filter(p => p.started)), text = JSON.stringify(now);
        if (text !== told) { told = text; host.send("wanted", now); }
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
        again({ all, places, users }, id) {
            const every = all || places.has(id);
            if (!every && !users.size) return;
            look([...asked].filter(([, { question }]) => { if (every) return true; const user = about(...question); return user === undefined || user !== null && [].concat(user).some(u => users.has(u)); }).map(([key]) => key));
            if (all) tell();
        },
        connected: tell,
        disconnected() { asked.clear(); told = "true"; },
    };
}
