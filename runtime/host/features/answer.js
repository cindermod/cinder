// What only the user sees, as a note above the message box: for a host where gateway.inject can't put it into the chat
// (js/cinder/answers.js). What is in it comes as the slot "answer:<id>", as in a window (modal.js).
//
// To the client, or to the system where the client has no place for it:
//   show(id, channelId, name, tree)   several can be there. Only while that chat is on screen, if it knows that.
//                                     channelId "": in any chat, and there is nothing to copy (an answer waits elsewhere)
//   tree(id, tree)                    drawn again
//   hide(id)
// From it: closed(id), copy(id), click(id, button)
import { readable } from "./lib/text.js";

const INJECT = "gateway.inject";

export default host => {
    const trees = new Map();   // id -> tree, as JSON text
    const open = new Map();    // id -> how to reach the side that shows it
    const tree = id => readable(JSON.parse(trees.get(id) || "null"));
    const closed = id => { if (open.delete(id)) host.cinder("answerClosed", id); };
    return {
        slot(name, json) {
            if (!name.startsWith("answer:")) return false;
            const id = name.slice(7);
            if (json) trees.set(id, json); else trees.delete(id);
            if (json && open.has(id)) open.get(id)("tree", id, tree(id));
            return true;
        },
        native: {
            // Whether a message that only the user sees has to come here: the plugin at work can't put it into the chat.
            answerNeeded: () => JSON.parse(globalThis.__native.hostInfo()).features[INJECT] !== "yes" || !host.mayUse(INJECT),
            answerShow(id, channelId, name) {
                const args = ["show", id, channelId, name, tree(id)];
                const side = [host.sendClient, host.send].find(send => send(...args) !== false);
                if (side) open.set(id, side);
                return !!side;
            },
            answerHide(id) {
                const send = open.get(id);
                return open.delete(id) && send("hide", id) !== false;
            },
        },
        from: {
            closed,
            copy(id) { if (open.has(id)) host.cinder("answerCopy", id); },
            click(id, button = 0) { host.cinder("uiClick", String(id), String(button)); },
        },
        disconnected() { for (const id of [...open.keys()]) closed(id); },
    };
};
