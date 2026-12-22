// Buttons next to the message box. @api/ChatButtons makes one element with all of them, as on desktop.
//
// To the client:   set([{ id, label, icon }])   when they change; [] when there are none. label is for people who
//                                               can't see the icon. icon: as in an element (cinder/ui.js iconNode), or not there.
// From the client: click(id, button)            button 0: a tap, 2: a long press
import { parts } from "./lib/text.js";

export default host => {
    let buttons = [];
    // Everything that can be clicked, with the first icon and the text in it.
    function find(node, out) {
        if (!node.click) { for (const c of node.c ?? []) find(c, out); return out; }
        const inside = [];
        const walk = n => { if (n.t === "text") inside.push(...n.icon ? [{ icon: { ...n.icon, tip: n.s } }] : parts(n.s)?.parts ?? []); for (const c of n.c ?? []) walk(c); };
        walk(node);
        const icon = inside.find(p => p.icon)?.icon, label = node.label || icon?.tip || inside.filter(p => typeof p === "string").join("").trim();
        if (icon || label) out.push({ id: node.click, label, ...(icon ? { icon } : {}) });
        return out;
    }
    const send = () => host.send("set", buttons);
    return {
        slot(name, json) {
            if (name !== "chatbar-buttons") return false;
            buttons = json ? find(JSON.parse(json), []) : [];
            if (host.state() === "yes") send();
            return true;
        },
        from: {
            click(id, button = 0) { host.cinder("uiClick", id, button); },
        },
        connected() { if (buttons.length) send(); },
    };
};
