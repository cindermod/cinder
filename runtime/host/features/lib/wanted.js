// What something listens to right now, for one feature: the client only copies that.
// The client gets it with wanted(names, watched) when it is ready, and again when it changes.
//   names              what the client has to ask about, or copy
//   watched            what Cinder's own stores only read, where that makes a difference: nobody waits for it
//   guarded            the names on which a plugin that protects something is on (definePlugin({ protects })): when
//                      no answer comes in time, the client mustn't go on without it
//   declared(plugin)   the names in the fields of a plugin that is on
//   add, remove        what is added while the plugin runs; one remove for each add
export function wanted(host, declared) {
    const counts = new Map();   // name -> { all, reads }: how many want it, and how many of them only read
    let sent, watching;
    function update() {
        const cinder = globalThis.__cinder;
        if (cinder && watching !== cinder) {
            watching = cinder;
            cinder.pluginHooks.add({ start: update, stop: update });
        }
        if (host.state() !== "yes") return;
        const on = (cinder?.plugins ?? []).filter(p => p.started);
        const names = new Set(on.flatMap(declared)), watched = [];
        for (const [name, c] of counts) if (c.all > c.reads) names.add(name);
        for (const name of counts.keys()) if (!names.has(name)) watched.push(name);
        const guarded = [...new Set(on.filter(p => cinder.protects?.(p.name)).flatMap(declared))].sort();
        const lists = [[...names].sort(), ...(watched.length || guarded.length ? [watched.sort()] : []), ...(guarded.length ? [guarded] : [])];
        const text = JSON.stringify(lists);
        if (text !== sent && host.send("wanted", ...lists)) sent = text;
    }
    return {
        add(name, reads = false) {
            if (!counts.has(name)) counts.set(name, { all: 0, reads: 0 });
            const c = counts.get(name);
            c.all++;
            if (reads) c.reads++;
            update();
            return true;
        },
        // The stores never take theirs back.
        remove(name) {
            const c = counts.get(name);
            if (c && !--c.all) counts.delete(name);
            update();
            return true;
        },
        connected: update,
        disconnected() { sent = undefined; },
    };
}
