// The client's side of features/lib/drawn.js: what plugins add to something Discord draws often.
//   const names = drawn(cinder, keys => ...draw these again...);
//   return { module(...) {...}, on: names.on };
//   names.get(key, ...question)   the last answer, at once: undefined for none. Never waits, so it can be
//                                 called while drawing. A new key or question goes to the plugins together
//                                 with the others of this moment; its answer comes with the callback.
const LIMIT = 800;   // less than the runtime keeps, so it never forgets one we still have

export function drawn(cinder, changed) {
    const known = new Map();   // key -> { question, answer }
    let asking = [];
    function send() {
        const list = asking;
        asking = [];
        cinder.post("rows", list);
        if (known.size <= LIMIT) return;
        const old = [...known.keys()].slice(0, known.size - LIMIT);
        for (const key of old) known.delete(key);
        cinder.post("forget", old);
    }
    return {
        get(key, ...question) {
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
        on: {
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
