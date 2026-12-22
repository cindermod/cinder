// Where Discord's gateway events come in, for gateway.events and gateway.rewrite.
//
// The socket decodes a dispatch and gives it to receiveDispatch(data, type, ...) of its GatewaySocketDispatcher,
// which queues it for Discord's stores. The socket has counted it by then (sequence number, READY, resuming), so
// what happens here never changes what Discord tells the gateway.
//
// Discord gets every event in the order it came. One that plugins may change holds up those after it, until its
// answer is there or its time is up. Nothing is held while no plugin asks for it.
import { marks } from "./marks.js";

const PATH = "modules/gateway/GatewaySocketDispatcher.tsx";
export const steps = {};   // change(data, type) -> undefined, or a promise: the new data, null to drop it, undefined to keep it
                           // copy(data, type): Discord gets it now
let hooked = false;
const queues = new WeakMap();   // dispatcher -> what is held, oldest first: { args, done, data }
const waiting = [10, 100, 1000];   // see lib/marks.js

// Finds and hooks it. false: this isn't it. undefined: it is, but not as we know it.
export function find(cinder, exports, path) {
    if (path !== PATH) return false;
    if (hooked) return true;
    const dispatcher = cinder.value(cinder.value(exports, "default"), "prototype");
    const receive = cinder.value(dispatcher, "receiveDispatch"), clear = cinder.value(dispatcher, "clear");
    if (typeof receive !== "function") return undefined;
    hooked = true;
    const held = marks(cinder, "gateway-held", waiting);   // how many waited at once
    function pass(on, args) {
        if (steps.copy) try { steps.copy(args[0], args[1]); } catch (e) { cinder.report("event"); }
        return receive.apply(on, args);
    }
    function release(on, queue) {
        while (queue.length && queue[0].done) {
            const { args, data } = queue.shift();
            if (data === null) continue;
            if (data) args[0] = data;
            // The next ones must not wait for ever because of this one.
            try { pass(on, args); } catch (e) { cinder.report("gateway"); }
        }
    }
    cinder.replace(dispatcher, "receiveDispatch", function (data, type) {
        let answer;
        if (steps.change) try { answer = steps.change(data, type); } catch (e) { cinder.report("gateway"); }
        const queue = queues.get(this) || [];
        if (!answer && !queue.length) return pass(this, arguments);
        queues.set(this, queue);
        const event = { args: [...arguments], done: !answer, data: undefined };
        queue.push(event);
        held(queue.length);
        const settle = out => { event.done = true; event.data = out; release(this, queue); };
        if (answer) answer.then(settle, () => settle(undefined));
        return undefined;
    });
    // Discord throws away what it hasn't handled yet, for a new session. So does this.
    if (typeof clear === "function") cinder.replace(dispatcher, "clear", function () {
        const queue = queues.get(this);
        if (queue) queue.length = 0;
        return clear.apply(this, arguments);
    });
    return true;
}
