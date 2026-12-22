// A menu that a plugin's own element opens (ContextMenuApi.openContextMenu), for example with a long press.
// contextMenuOpen(navId): the runtime has made the menu, and gives its entries for this navId.
import { menu, nav } from "./lib/menu.js";

const entries = menu(({ navId }) => [nav(navId)]);
export default host => ({
    ...entries(host),
    native: {
        contextMenuOpen: navId => host.send("open", String(navId)),
    },
});
