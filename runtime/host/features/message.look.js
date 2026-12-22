// How plugins draw messages differently (@api/MessageLooks.js). The runtime only keeps what they said. The client has
// all of it before it draws, so drawing a message asks nothing.
//
// To the client:   looks(plugin, [[id, look], ...], all)   look: see looks.mjs. null: as Discord has it. all: these are
//                                                          all of this plugin's, whatever it had before
//                  rule(plugin, { except: [ids] })         every message in an NSFW channel is blurred. null: none
//                  spoken([plugins])                       the ones that are on and have said all they know. Until a
//                                                          plugin that protects pictures is in here, pictures are held back
//                  gone(plugin)                            it is off: nothing of it is left
import { isId, lookFrom } from "../looks.mjs";

const LIMIT = 1000;   // messages a plugin changes. The oldest go first, but never one that hides something

export default host => {
    const said = new Map();   // plugin -> { looks: Map, rule, spoken, due: Set of ids, all, ruleDue }
    let waiting = false, watching, told = "[]";
    const hides = look => look.hide || look.blur;

    function flush() {
        waiting = false;
        const C = globalThis.__cinder, on = name => C.plugins.some(p => p.name === name && p.started);
        for (const [plugin, s] of [...said]) {
            // It stopped, or its start failed.
            if (!on(plugin)) { said.delete(plugin); host.send("gone", plugin); continue; }
            if (host.state() !== "yes") continue;
            if (s.all) host.send("looks", plugin, [...s.looks], true);
            else if (s.due.size) host.send("looks", plugin, [...s.due].map(id => [id, s.looks.get(id) ?? null]), false);
            if (s.ruleDue) host.send("rule", plugin, s.rule);
            s.due.clear();
            s.all = s.ruleDue = false;
        }
        if (host.state() !== "yes") return;
        const spoken = [...said].filter(([, s]) => s.spoken).map(([plugin]) => plugin), text = JSON.stringify(spoken);
        if (text !== told) { told = text; host.send("spoken", spoken); }
    }
    function soon() {
        const C = globalThis.__cinder;
        if (watching !== C) {
            watching = C;
            C.pluginHooks.add({ start: soon, stop: soon });
        }
        if (waiting) return;
        waiting = true;
        Promise.resolve().then(flush);
    }
    function put(s, id, look) {
        if (!isId(id)) return;
        s.looks.delete(id);
        const now = lookFrom(look);
        if (now) s.looks.set(id, now);
        s.due.add(id);
    }
    return {
        native: {
            messageLook(plugin, text) {
                const C = globalThis.__cinder, p = C.plugins.find(x => x.name === plugin);
                // Something it began before it was switched off.
                if (!p || !p.started && C.currentPlugin !== plugin) return false;
                if (!said.has(plugin)) said.set(plugin, { looks: new Map(), rule: null, spoken: false, due: new Set(), all: false, ruleDue: false });
                const s = said.get(plugin), [what, value] = JSON.parse(text);
                if (what === "set") for (const [id, look] of value) put(s, id, look);
                else if (what === "all") {
                    s.looks.clear();
                    for (const [id, look] of value) put(s, id, look);
                    s.all = s.spoken = true;
                } else if (what === "channels") {
                    s.rule = value?.nsfw === true && value.blur === true ? { except: (Array.isArray(value.except) ? value.except : []).filter(isId) } : null;
                    s.ruleDue = s.spoken = true;
                } else return false;
                let over = s.looks.size - LIMIT;
                if (over > 0) for (const [id, look] of s.looks) { if (over <= 0) break; if (!hides(look)) { s.looks.delete(id); s.due.add(id); over--; } }
                soon();
                return true;
            },
        },
        connected() {
            told = "[]";
            for (const s of said.values()) s.all = s.ruleDue = true;
            soon();
        },
    };
};
