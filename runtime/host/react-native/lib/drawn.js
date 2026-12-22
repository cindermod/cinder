// The client's side of features/lib/drawn.js: what plugins add to something Discord draws often.
//   const names = drawn(cinder, keys => ...draw these again...);
//   return { module(...) {...}, on: names.on };
//   names.get(key, ...question)   the last answer, at once: undefined for none. Never waits, so it can be
//                                 called while drawing. A new key or question goes to the plugins together
//                                 with the others of this moment; its answer comes with the callback.
//                                 The same objects in the question cost nothing, so keep them.
//   names.last(key)               the last answer, without asking.
//   names.wanted                  false while no plugin that is on adds anything: then don't do anything at all.
//   names.wants(kind)             the same for one kind of question, where a feature has several.
//   drawn(cinder, changed, { started, onlyWords, inUse })
//        started()   a plugin has begun to add something: ask for what is on screen already
//        onlyWords   the place can't show pictures: a text has their labels instead
//        inUse(key)  it is on screen, so it is never forgotten
// lib/lists.js does all of this for what React draws, lib/rows.js for the messages in a chat.
const LIMIT = 800;   // less than the runtime keeps, so it never forgets one we still have

export function drawn(cinder, changed, { started, onlyWords, inUse = () => false } = {}) {
    const known = new Map();   // key -> { parts, question, answer }: question is parts as text
    let asking = [], wanted = true;
    function send() {
        const list = asking;
        asking = [];
        if (!list.length) return;
        cinder.post("rows", list, onlyWords);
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
        get wanted() { return !!wanted; },
        wants: kind => wanted === true || !!wanted && wanted.includes(kind),
        last(key) { const k = known.get(key); return k && k.answer; },
        get(key, ...question) {
            if (!wanted) return undefined;
            const k = known.get(key);
            if (k && k.parts.length === question.length && k.parts.every((p, i) => p === question[i])) return k.answer;
            const text = JSON.stringify(question);
            if (k && k.question === text) k.parts = question;
            else {
                known.delete(key);
                known.set(key, { parts: question, question: text, answer: k && k.answer });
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
            wanted(now) {
                const before = wanted;
                wanted = now;
                if (now) {
                    const more = before !== true && (!before || now === true || now.some(kind => !before.includes(kind)));
                    if (more && started) started();
                    return;
                }
                const keys = [...known.keys()], shown = keys.filter(key => known.get(key).answer !== undefined);
                known.clear();
                asking = [];
                if (keys.length) cinder.post("forget", keys);
                if (shown.length) changed(shown);
            },
        },
    };
}
