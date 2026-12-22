// Chats that a plugin keeps above the others in the list of private chats: definePlugin's
//   dmSections: () => [{ slot, ids, collapsed }]   in this order. slot: the name of the element slot with the
//                                                  title ("dm-top:<any chat>"), ids: the chats, also ones that
//                                                  aren't open, collapsed: only the title is shown
// To the client:   sections([...])   the same, whenever it changes. Only the list on this device follows it.
//                  set(slot, tree)   a title (lib/slot.js). From it: click, input
import { slot } from "./lib/slot.js";

const TITLE = /^dm-top:\d+$/;
const titles = slot(name => TITLE.test(name) ? name : undefined);

export default host => {
    const elements = titles(host);
    let sent = "[]";
    function sections() {
        const C = globalThis.__cinder, plugin = C?.plugins.find(p => p.started && typeof p.dmSections === "function");
        if (!plugin) return [];
        const seen = new Set();   // a chat has one place
        return C.runAs(plugin.name, plugin.dmSections, plugin).filter(s => TITLE.test(s?.slot) && Array.isArray(s.ids)).map(({ slot, ids, collapsed }) =>
            ({ slot, ids: ids.map(String).filter(id => /^\d+$/.test(id) && !seen.has(id) && seen.add(id)), collapsed: !!collapsed }));
    }
    function tell() {
        let now;
        try { now = sections(); } catch (e) { host.log("error", globalThis.__cinder.errorWords(e)); now = []; }
        const text = JSON.stringify(now);
        if (text !== sent && host.send("sections", now)) sent = text;
    }
    return {
        ...elements,
        connected() { elements.connected(); tell(); },
        disconnected() { sent = "[]"; },
        again: tell,
    };
};
