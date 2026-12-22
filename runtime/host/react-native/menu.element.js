// A sheet of our own with Discord's rows, over the one that the element is in.
import { openMenu } from "./lib/menu.js";

export default cinder => ({
    module(exports, { path }) {
        // As for windows (modal.js): the other parts are loaded when needed.
        if (path === "design/components/Text/native/Text.tsx") cinder.ready();
    },
    on: { open(navId) { openMenu(cinder, { navId }); } },
});
