// What something listens to right now, for one feature: the client only copies that.
// The client gets the whole list with "wanted" when it is ready, and again when it changes.
//   declared(plugin)   the names in the fields of a plugin that is on
//   add, remove        what is added while the plugin runs; one remove for each add
export function wanted(host, declared) {
    const counts = new Map();   // name -> how many want it
    let sent, watching;
    function update() {
        const cinder = globalThis.__cinder;
        if (cinder && watching !== cinder) {
            watching = cinder;
            cinder.pluginHooks.add({ start: update, stop: update });
        }
        if (host.state() !== "yes") return;
        const on = (cinder?.plugins ?? []).filter(p => p.started);
        const names = [...new Set([...counts.keys(), ...on.flatMap(declared)])].sort();
        const text = JSON.stringify(names);
        if (text !== sent && host.send("wanted", names)) sent = text;
    }
    return {
        add(name) {
            counts.set(name, (counts.get(name) ?? 0) + 1);
            update();
            return true;
        },
        remove(name) {
            const n = counts.get(name) ?? 0;
            if (n > 1) counts.set(name, n - 1); else counts.delete(name);
            update();
            return true;
        },
        connected: update,
        disconnected() { sent = undefined; },
    };
}
