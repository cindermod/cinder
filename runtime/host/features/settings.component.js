// A plugin's own settings, and what every place for plugin elements shares.
//
// uiSet(slot, tree): the element tree of one place, as JSON text ("" when it is empty). The feature that
// has the place takes it: each slot.* and modal has slot(name, tree), which returns true for its own.
// Here: "setting:<plugin>:<key>". docs/host-contract.md has the format of a tree.
import { readable } from "./lib/text.js";

export default host => ({
    native: {
        uiSet: (slot, tree) => host.slot(String(slot), String(tree ?? "")),
        pointerInside: () => undefined,   // no pointer: nothing is ever hovered
    },
    slot(name, tree) {
        if (!name.startsWith("setting:")) return false;
        host.send("set", name, tree && JSON.stringify(readable(JSON.parse(tree))));
        return true;
    },
    from: {
        // A plugin's page was opened or closed: only then are its elements made.
        expanded(plugin, open) { host.cinder("settingsExpanded", plugin, open ? "1" : ""); },
        click(id) { host.cinder("uiClick", String(id), "0"); },
        input(id, text) { host.cinder("uiInput", id, text); },
        changed(plugin, key) {
            host.cinder("settingChanged", plugin, key);
            globalThis.__native.requestRedraw();   // it can change what the plugin shows in rows
        },
    },
});
