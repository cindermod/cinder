// requestRedraw(), decorationsChanged(): something a plugin shows has changed. Everything that is drawn
// (lib/drawn.js) asks the plugins again, and sends its client what is different. It needs nothing from the
// client. Many at once count as one.
const SOON = 50;

export default host => {
    let waiting = false, watching;
    function soon() {
        const C = globalThis.__cinder;
        if (!C) return false;
        if (watching !== C) {   // a plugin that starts or stops changes what is shown too
            watching = C;
            C.pluginHooks.add({ start: soon, stop: soon });
        }
        if (waiting) return true;
        waiting = true;
        C.timers.setTimeout(() => { waiting = false; host.again(); }, SOON);
        return true;
    }
    return { alone: true, native: { requestRedraw: soon, decorationsChanged: soon }, connected: soon };
};
