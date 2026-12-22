// Copies of what Discord gets from its gateway. Plugins see only the fields that gateway.json names; Discord's
// own data isn't touched. Where they come from is in lib/gateway.js.
import list from "../gateway.json";
import { makeFilter } from "../gateway.mjs";
import { find, steps } from "./lib/gateway.js";

export default cinder => {
    const pick = makeFilter(list);
    let wanted;   // undefined: the runtime hasn't said yet
    steps.copy = (data, type) => {
        // READY always goes through the filter: that is where it learns which session is this device's.
        if (wanted && !wanted.has(type) && type !== "READY") return;
        const d = pick(type, data);
        if (d !== undefined) cinder.post("event", type, JSON.stringify({ d }));
    };
    return {
        module(exports, { path }) {
            const found = find(cinder, exports, path);
            if (found === false) return;
            if (found) cinder.ready(); else cinder.missing();
        },
        on: {
            wanted(types) { wanted = new Set(types); },
        },
    };
};
