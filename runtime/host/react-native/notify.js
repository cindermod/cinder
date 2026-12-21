// A notification while the app is open: a bar at the top of the screen for some seconds. Where the system
// side has notifications of its own, this isn't used.
import { place, show } from "./lib/bars.js";
import { ui } from "./lib/ui.js";

const SECONDS = 6;

export default cinder => {
    let watching = false;
    return {
        module(exports, { path }) { if (place(cinder, exports, path)) cinder.ready(); },
        on: {
            show(title, text, id) {
                show({ id: `notify-${id}`, title, text, seconds: SECONDS, tapped: () => cinder.post("clicked", id), closed() { } });
            },
            // The runtime wants to know from now on whether the app is in front.
            watch() {
                if (watching) return;
                watching = true;
                const { AppState } = ui(cinder).RN;
                const tell = state => cinder.post("focus", state !== "background" && state !== "inactive");
                AppState.addEventListener("change", tell);
                tell(AppState.currentState);
            },
        },
    };
};
