// A place for elements of plugins (docs/host-contract.md has the format of a tree).
//
// To the client:   set(name, tree)    the tree of one place, or null when it is empty. Again after a restart.
//                                      A text with pictures in it has parts (lib/text.js).
// From the client: click(id, button)  button 0: a tap, 2: a long press
//                  input(id, text)
// place(name) gives the client's name for a slot of cinder/ui, or undefined when it isn't one of these.
import { readable } from "./text.js";

export const slot = place => host => {
    const trees = new Map();
    const send = name => host.send("set", place(name), readable(JSON.parse(trees.get(name) ?? "null")));
    return {
        slot(name, tree) {
            if (place(name) === undefined) return false;
            if (tree) trees.set(name, tree); else if (!trees.delete(name)) return true;
            if (host.state() === "yes") send(name);
            return true;
        },
        from: {
            click(id, button = 0) { host.cinder("uiClick", String(id), String(button)); },
            input(id, text) { host.cinder("uiInput", id, text); },
        },
        connected() { for (const name of trees.keys()) send(name); },
    };
};
