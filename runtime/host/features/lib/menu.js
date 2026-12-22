// The runtime's half of the menus. The client asks for the entries when a menu opens, and says which one
// was tapped:
//   entries(target) -> { n, entries, hide? }     entries as cinder.js describes them (rowOf); hide: ids of
//                                                Discord's own rows that plugins don't want there
//   act(n, target, plugin, id)
// target says what was pressed, in ids or as the message itself. It comes back with the tap: the runtime
// keeps only the actions of the menu it built last, and with two menus open that can be another one.
// Then the menu is built again for this target first, so an entry never acts on something else.
// again: tells the client that what is in an open menu may have changed (requestRedraw), for five minutes after one was
// asked for. The client asks again only if it still is open.
const OPEN = 300000;
const last = new Map();   // the runtime's name of a menu -> number of the one it built last
let built = 0;

// menus(target) -> [[name, host => entries, or { entries, hide }], ...]. name is that of the runtime's menu ("message" or a navId).
export const menu = menus => host => {
    function build(target) {
        const entries = [], hide = new Set();
        for (const [name, make] of menus(target)) {
            last.set(name, built + 1);
            try {
                const made = make(host);
                if (Array.isArray(made)) { entries.push(...made); continue; }
                entries.push(...made.entries);
                for (const id of made.hide) hide.add(id);
            } catch (e) { host.log("error", `${name}: ${e?.name ?? "failed"}`); }
        }
        return { n: ++built, entries, ...hide.size ? { hide: [...hide] } : {} };
    }
    let until = 0;
    return {
        again({ all, places }, id) { if ((all || places.has(id)) && Date.now() < until) host.send("again"); },   // not for each status or typing user
        from: {
            entries(target) { until = Date.now() + OPEN; return build(target); },
            act(n, target, plugin, id) {
                const names = menus(target).map(([name]) => name);
                if (names.some(name => last.get(name) !== n)) {
                    // Gone or switched off since: nothing happens.
                    if (!build(target).entries.some(e => e.plugin === plugin && e.id === id && !e.disabled)) return;
                }
                host.cinder("menuAction", plugin, id);
            },
        },
    };
};

// A menu the runtime knows by Vencord's navId, for up to two ids.
export const nav = (navId, a, b) => [navId, host => JSON.parse(host.cinder("navMenu", navId, a, b) || "[]").map(e => ({ ...e, id: `${navId}|${e.id}` }))];
