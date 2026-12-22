// Text after the time of a message. The time is a text in the data of the row, so this can only be text too:
// icons come as their labels ("delay of 3 seconds"), which is also what a tooltip would say on desktop.
import { drawn } from "./lib/drawn.js";
import { rows, settle, words } from "./lib/rows.js";

const LONGEST = 80;   // characters. The name and the time come first.

export default cinder => {
    const list = rows(cinder), done = settle(cinder);
    const texts = drawn(cinder, ids => list.again(ids), { started: () => list.ask(), onlyWords: true });
    list.add({
        wanted: () => texts.wanted,
        change({ timestamp, timestampAccessibilityLabel, username }, { id, message }) {
            // Only the first of several messages in a row has a line with the name and the time.
            if (typeof timestamp !== "string" || typeof username !== "string") return undefined;
            let text = words(texts.get(id, message));
            if (!text) return undefined;
            if (text.length > LONGEST) text = `${text.slice(0, LONGEST - 1).trim()}…`;
            return { timestamp: `${timestamp}  ·  ${text}`, timestampAccessibilityLabel: `${timestampAccessibilityLabel || timestamp}, ${text}` };
        },
    });
    return { late: true, module(exports, info) { done(info, list.look(exports, info)); }, on: texts.on };
};
