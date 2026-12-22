// The author's name on a message: only the one in the line with the time, as on desktop. Names in replies,
// mentions and lists stay.
import { drawn } from "./lib/drawn.js";
import { rows, settle, words } from "./lib/rows.js";

export default cinder => {
    const list = rows(cinder), done = settle(cinder);
    const names = drawn(cinder, ids => list.again(ids), { started: () => list.ask(), onlyWords: true });
    list.add({
        wanted: () => names.wanted,
        change({ username }, { id, message }) {
            if (typeof username !== "string") return undefined;
            const name = words(names.get(id, message, username));
            return name ? { username: name } : undefined;
        },
    });
    return { late: true, module(exports, info) { done(info, list.look(exports, info)); }, on: names.on };
};
