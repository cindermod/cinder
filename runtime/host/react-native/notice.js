// A bar at the top of the screen with a text, a button and a way to close it. It stays until then.
import { hide, place, show } from "./lib/bars.js";

export default cinder => ({
    module(exports, { path }) { if (place(cinder, exports, path)) cinder.ready(); },
    on: {
        show(id, text, button) {
            show({ id: `notice-${id}`, text, button, stays: true, tapped: () => cinder.post("event", id, "button"), closed: () => cinder.post("event", id, "closed") });
        },
        clear(id) { hide(`notice-${id}`); },
    },
});
