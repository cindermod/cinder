// Something a plugin shows has changed. What is drawn (lib/drawn.js) asks the plugins again, and sends its client
// what is different. It needs nothing from the client. Many at once count as one.
//   requestRedraw()                       anything may have: everything asks again
//   requestRedraw("text.channelRow", ...) only what these features draw
//   decorationsChanged()                  as requestRedraw()
//   decorationsChanged("<user id>", ...)  only what is about these users. "typing": about who types
const SOON = 50;

export default host => {
    let waiting = false, watching, what;
    const fresh = () => ({ all: false, places: new Set(), users: new Set() });
    what = fresh();
    function soon() {
        const C = globalThis.__cinder;
        if (!C) return false;
        if (watching !== C) {   // a plugin that starts or stops changes what is shown too
            watching = C;
            C.pluginHooks.add({ start: all, stop: all });
        }
        if (waiting) return true;
        waiting = true;
        C.timers.setTimeout(() => {
            const now = what;
            waiting = false;
            what = fresh();
            host.again(now);
        }, SOON);
        return true;
    }
    const all = () => { what.all = true; return soon(); };
    const some = kind => (...ids) => {
        // .then(requestRedraw) and the like hand over something that is no name: then it is anything.
        if (!ids.length || !ids.every(id => typeof id === "string" && id)) return all();
        for (const id of ids) what[kind].add(id);
        return soon();
    };
    return { alone: true, native: { requestRedraw: some("places"), decorationsChanged: some("users") }, connected: all };
};
