// Events that plugins may change before Discord handles them: changes.json says which, and changes.mjs how far.
// Every other event only waits if one of these is in front of it. See lib/gateway.js.
import list from "../gateway.json";
import { listed, mayDrop, MEDIA, rewritten } from "../changes.mjs";
import { makeFilter } from "../gateway.mjs";
import { find, steps } from "./lib/gateway.js";
import { keep } from "./lib/kept.js";
import { marks } from "./lib/marks.js";

// How long an event waits for the plugins. Then Discord gets the original, and it is counted as "gateway-late".
const LIMIT = 500;
// After so many in a row, plugins aren't asked for a while: a slow one must not slow down the whole app.
const LATE = 3, PAUSE = 60000;
// Discord's own messages are far smaller. A bigger one goes on without the plugins ("gateway-big").
const BIG = 1 << 19;

export default cinder => {
    const pick = makeFilter(list);
    let wanted = new Set(), late = 0, paused = false, me, count = 0, changes = 0;
    const askedFor = marks(cinder, "gateway-asked", [1, 100, 1000, 10000]), changedSo = marks(cinder, "gateway-changed", [1, 10, 100]);
    const took = marks(cinder, "gateway-ms", [10, 50, 100, 250]);   // the longest answer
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
        const frame = JSON.stringify({ d: pick(type, data) });
        if (frame.length > BIG) { cinder.report("gateway-big"); return undefined; }
        askedFor(++count);
        const start = Date.now(), out = await cinder.ask(LIMIT, "change", type, frame);
        if (out !== undefined) took(Date.now() - start);
        answered(out);
        if (!out) return undefined;
        // Discord waits for the own messages, to know that they arrived.
        if (out.drop) {
            if (!mayDrop(type) || !me || !data.author || data.author.id === me) return undefined;
            changedSo(++changes);
            return null;
        }
        if (!out.changes) return undefined;
        changedSo(++changes);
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
