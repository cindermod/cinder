// The client's side of features/lib/drawn.js: what plugins add to something Discord draws often.
//   const names = drawn(cinder, keys => ...draw these again...);
//   return { module(...) {...}, on: names.on };
//   names.wants(kind)             whether a running plugin adds something of this kind of question, or anything
//                                 (without a kind). While it doesn't, a hook does nothing but ask this.
//                                 True until the runtime has said it, so that what is drawn first isn't left out.
//   names.get(key, ...question)   the last answer, at once: undefined for none. Never waits, so it can be
//                                 called while drawing. A new key or question goes to the plugins together
//                                 with the others of this moment; its answer comes with the callback.
// inUse(key): it is on screen, so it is never forgotten. more(): a plugin wants something it didn't before.
// lib/rows.js does all of this for what React draws.
const LIMIT = 800;   // less than the runtime keeps, so it never forgets one we still have

export function drawn(cinder, changed, { inUse = () => false, more = () => { } } = {}) {
    const known = new Map();   // key -> { question, answer }
    let asking = [], wanted = true;   // the runtime says so soon; what is drawn before that asks
    const wants = kind => wanted === true || !!wanted && (kind === undefined || wanted.includes(kind));
    function send() {
        const list = asking;
        asking = [];
        if (!list.length) return;
        cinder.post("rows", list);
        const old = [];
        for (const key of known.keys()) {
            if (known.size - old.length <= LIMIT) break;
            if (!inUse(key)) old.push(key);
        }
        if (!old.length) return;
        for (const key of old) known.delete(key);
        cinder.post("forget", old);
    }
    return {
        wants,
        get(key, ...question) {
            if (!wanted) return undefined;
            const text = JSON.stringify(question);
            const k = known.get(key);
            if (!k || k.question !== text) {
                known.delete(key);
                known.set(key, { question: text, answer: k && k.answer });
                if (!asking.length) Promise.resolve().then(send);
                asking.push([key, ...question]);
            }
            return k && k.answer;
        },
        // The last answer, without asking.
        last(key) { const k = known.get(key); return k && k.answer; },
        on: {
            wanted(now) {
                const before = wanted;
                wanted = now;
                if (!now) {
                    const keys = [...known.keys()];
                    known.clear();
                    asking = [];
                    if (keys.length) changed(keys);
                } else if (before !== true && (now === true || !before || now.some(kind => !before.includes(kind)))) more();
            },
            answers(list) {
                const keys = [];
                for (const [key, answer] of list) {
                    const k = known.get(key);
                    if (!k) continue;
                    k.answer = answer === null ? undefined : answer;
                    keys.push(key);
                }
                if (keys.length) changed(keys);
            },
        },
    };
}
