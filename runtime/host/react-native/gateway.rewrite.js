// Events that plugins may change before Discord handles them: changes.json says which, and changes.mjs how far.
// Every other event only waits if one of these is in front of it. See lib/gateway.js.
import list from "../gateway.json";
import { listed, mayDrop, MEDIA, rewritten } from "../changes.mjs";
import { makeFilter } from "../gateway.mjs";
import { find, steps } from "./lib/gateway.js";
import { keep } from "./lib/kept.js";

// How long an event waits for the plugins. Then Discord gets the original, and it is counted as "gateway-late".
const LIMIT = 500;
// After so many in a row, plugins aren't asked for a while: a slow one must not slow down the whole app.
const LATE = 3, PAUSE = 60000;

export default cinder => {
    const pick = makeFilter(list);
    let wanted = new Set(), late = 0, paused = false, me;
    function answered(out) {
        if (out !== undefined) { late = 0; return; }
        cinder.report("gateway-late");
        if (paused || ++late < LATE) return;
        paused = true;
        late = 0;
        cinder.report("gateway-paused");
        setTimeout(() => { paused = false; }, PAUSE);
    }
    async function ask(data, type) {
        const out = await cinder.ask(LIMIT, "change", type, JSON.stringify({ d: pick(type, data) }));
        answered(out);
        if (!out) return undefined;
        // Discord waits for the own messages, to know that they arrived.
        if (out.drop) return mayDrop(type) && me && data.author && data.author.id !== me ? null : undefined;
        if (!out.changes) return undefined;
        const changed = rewritten(type, data, out.changes);
        const before = {};
        for (const f of [...MEDIA, "message_snapshots"]) if (changed[f] !== data[f]) before[f] = data[f];
        if (Object.keys(before).length) keep(data.id, "sent", before);
        return changed;
    }
    steps.change = (data, type) => {
        if (type === "READY") me = data && data.user && data.user.id;
        return !paused && data && wanted.has(type) && listed("rewrite", type) ? ask(data, type) : undefined;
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
